// QuoteBuddy AI Quote Detect Worker — Hardened Decision Workspace Worker
// Endpoint: POST /parse-quote
// Store your OpenAI key as a Cloudflare Worker Secret named OPENAI_API_KEY.
// Do NOT paste your API key into this file or into GitHub.

const DEFAULT_MODEL = "gpt-4o-mini";
const MAX_BODY_BYTES = 180_000;       // Prevent huge uploads from burning Worker/OpenAI time.
const MAX_QUOTE_CHARS = 9_000;        // Keeps AI calls faster and cheaper.
const MAX_PROJECT_CHARS = 3_000;

function corsHeaders(request, env) {
  // For early testing, this allows all origins.
  // For production, add ALLOWED_ORIGIN in Cloudflare Worker Variables, e.g.
  // https://your-site.pages.dev or https://yourdomain.com
  const origin = request.headers.get("Origin") || "*";
  const allowed = env.ALLOWED_ORIGIN || "*";
  const allowOrigin = allowed === "*" ? "*" : (origin === allowed ? origin : allowed);

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
    "Access-Control-Allow-Headers": "Content-Type, X-QuoteBuddy-Token",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

export default {
  async fetch(request, env) {
    const startedAt = Date.now();
    const headers = corsHeaders(request, env);
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    // Lightweight health check for debugging. This does not call OpenAI.
    if (url.pathname === "/health") {
      return json({
        ok: true,
        service: "quotebuddy-ai-detect",
        endpoint: "/parse-quote",
        hasOpenAISecret: Boolean(env.OPENAI_API_KEY),
        model: env.OPENAI_MODEL || DEFAULT_MODEL
      }, 200, headers);
    }

    if (url.pathname !== "/parse-quote") {
      return json({ error: "Use POST /parse-quote", hint: "Try /health to verify the Worker is alive." }, 404, headers);
    }

    if (request.method !== "POST") {
      return json({ error: "Use POST /parse-quote" }, 405, headers);
    }

    if (!env.OPENAI_API_KEY) {
      return json({
        error: "Missing OPENAI_API_KEY secret in Cloudflare Worker settings.",
        fix: "Add a Worker Secret named OPENAI_API_KEY. Do not put the key in GitHub or index.html."
      }, 500, headers);
    }

    // Optional lightweight abuse guard. Leave unset for easiest testing.
    // If REQUIRE_QUOTEBUDDY_TOKEN=true, frontend must send X-QuoteBuddy-Token matching QUOTEBUDDY_TOKEN.
    if (String(env.REQUIRE_QUOTEBUDDY_TOKEN || "").toLowerCase() === "true") {
      const suppliedToken = request.headers.get("X-QuoteBuddy-Token") || "";
      if (!env.QUOTEBUDDY_TOKEN || suppliedToken !== env.QUOTEBUDDY_TOKEN) {
        return json({ error: "Unauthorized quote detection request." }, 401, headers);
      }
    }

    const lengthHeader = request.headers.get("Content-Length");
    const contentLength = lengthHeader ? Number(lengthHeader) : 0;
    if (contentLength && contentLength > MAX_BODY_BYTES) {
      return json({
        error: "Request is too large.",
        limit: `${MAX_BODY_BYTES} bytes`,
        hint: "Paste the quote text only, not an entire long document."
      }, 413, headers);
    }

    let body;
    try {
      body = await request.json();
    } catch (err) {
      return json({ error: "Invalid JSON body.", detail: String(err) }, 400, headers);
    }

    const quoteText = String(
      body.quoteText || body.text || body.content || body.input || body.message || ""
    ).trim();

    const sourceType = String(body.sourceType || "unknown");
    const sourceName = String(body.sourceName || "");
    const project = normalizeProject(body.project || body.projectScope || body.scope || {});

    if (!quoteText || quoteText.length < 10) {
      return json({
        error: "No usable quote text received.",
        receivedKeys: Object.keys(body || {}),
        hint: "The frontend should send JSON with { quoteText: '...' }."
      }, 400, headers);
    }

    const trimmedQuoteText = quoteText.slice(0, MAX_QUOTE_CHARS);
    const projectContext = JSON.stringify(project).slice(0, MAX_PROJECT_CHARS);

    const schema = quoteDecisionSchema();
    const prompt = buildPrompt({ projectContext, trimmedQuoteText, sourceType, sourceName });

    let openaiResponse;
    try {
      openaiResponse = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: env.OPENAI_MODEL || DEFAULT_MODEL,
          input: prompt,
          text: {
            format: {
              type: "json_schema",
              name: "quote_decision_card",
              schema,
              strict: true
            }
          },
          // Keep answers compact and fast. The schema does most of the work.
          max_output_tokens: 1800
        })
      });
    } catch (err) {
      return json({ error: "Could not reach OpenAI API.", detail: String(err) }, 502, headers);
    }

    const raw = await openaiResponse.text();

    if (!openaiResponse.ok) {
      const detail = safeJson(raw) || raw;
      return json({
        error: "OpenAI API returned an error.",
        status: openaiResponse.status,
        detail: publicOpenAIError(detail)
      }, 502, headers);
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return json({ error: "OpenAI returned a non-JSON envelope.", detail: "Try again." }, 502, headers);
    }

    const outputText = extractOutputText(data);
    if (!outputText) {
      return json({ error: "OpenAI response did not include quote card output.", detail: "Try again." }, 502, headers);
    }

    let quoteCard;
    try {
      quoteCard = normalizeQuoteCard(JSON.parse(outputText));
    } catch (err) {
      return json({ error: "Could not parse quote card JSON from OpenAI output.", detail: "Try again." }, 502, headers);
    }

    return json({
      ok: true,
      source: "openai",
      model: env.OPENAI_MODEL || DEFAULT_MODEL,
      processingMs: Date.now() - startedAt,
      quoteCard
    }, 200, headers);
  }
};

function buildPrompt({ projectContext, trimmedQuoteText, sourceType, sourceName }) {
  return `You are QuoteBuddy's AI Quote Detect engine for a quote decision workspace.

Goal: turn messy service quote text into a decision-ready quote card. The user needs to know whether the quote is clear, risky, missing important details, and worth comparing.

Source type: ${sourceType || "unknown"}
Source name/file: ${sourceName || "unknown"}
Project context from the user:
${projectContext}

Strict rules:
- Do not invent information.
- Only mark details as confirmed if they are explicitly present in the quote text.
- Use the project context only to judge fit, missing details, useful questions, and bestFor.
- If a detail is missing, implied, vague, or uncertain, put it under unclear or missingDetails.
- Separate confirmed facts from assumptions.
- Do not call a quote low risk if price, scope, fees, and timeline are unclear.
- If the quote says "starting at", "from", "minimum", "base price", or similar, priceType must not be fixed.
- If a range is present, priceType should be range and price may be null unless a clear main total is present.
- Price should be numeric only when a main total price is clearly present.
- priceDisplay should preserve the human-readable price such as "$240", "$150-$250", "$75/hour", "Starting at $99".
- Keep lists short and useful. Prefer 3-7 items per list.
- followUpQuestions should be direct, copyable questions the user can send to the business.
- quoteQualityScore: 0 means unusable, 100 means complete and decision-ready.
- clarityScore: 0 means unclear, 100 means very clear.
- riskScore: 0 means low risk, 100 means high risk.
- riskLevel must match riskScore: 0-33 low, 34-66 medium, 67-100 high.
- clarityLevel must match clarityScore: 0-49 low, 50-79 medium, 80-100 high.
- bestFor should be short, like "clear scope", "low risk", "fast availability", "lowest price", or "needs follow-up".
- summary should be one or two concise sentences.
- reviewWarning should remind the user to review before saving when anything is uncertain.

Quote text:
${trimmedQuoteText}`;
}

function quoteDecisionSchema() {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      businessName: { type: "string" },
      contactPerson: { type: "string" },
      phone: { type: "string" },
      email: { type: "string" },
      website: { type: "string" },

      price: { type: ["number", "null"] },
      priceDisplay: { type: "string" },
      priceType: { type: "string", enum: ["fixed", "estimate", "hourly", "starting_at", "range", "unknown"] },

      deposit: { type: "string" },
      fees: { type: "array", items: { type: "string" } },
      discounts: { type: "array", items: { type: "string" } },
      paymentTerms: { type: "string" },

      includes: { type: "array", items: { type: "string" } },
      excludes: { type: "array", items: { type: "string" } },
      addOns: { type: "array", items: { type: "string" } },

      timeline: { type: "string" },
      expirationDate: { type: "string" },
      warranty: { type: "string" },
      cancellationPolicy: { type: "string" },

      confirmed: { type: "array", items: { type: "string" } },
      unclear: { type: "array", items: { type: "string" } },
      missingDetails: { type: "array", items: { type: "string" } },
      riskFlags: { type: "array", items: { type: "string" } },
      followUpQuestions: { type: "array", items: { type: "string" } },

      quoteQualityScore: { type: "number", minimum: 0, maximum: 100 },
      clarityScore: { type: "number", minimum: 0, maximum: 100 },
      riskScore: { type: "number", minimum: 0, maximum: 100 },
      clarityLevel: { type: "string", enum: ["high", "medium", "low"] },
      riskLevel: { type: "string", enum: ["low", "medium", "high"] },
      confidenceLevel: { type: "string", enum: ["high", "medium", "low"] },

      bestFor: { type: "string" },
      summary: { type: "string" },
      reviewWarning: { type: "string" }
    },
    required: [
      "businessName", "contactPerson", "phone", "email", "website",
      "price", "priceDisplay", "priceType", "deposit", "fees", "discounts", "paymentTerms",
      "includes", "excludes", "addOns", "timeline", "expirationDate", "warranty", "cancellationPolicy",
      "confirmed", "unclear", "missingDetails", "riskFlags", "followUpQuestions",
      "quoteQualityScore", "clarityScore", "riskScore", "clarityLevel", "riskLevel", "confidenceLevel",
      "bestFor", "summary", "reviewWarning"
    ]
  };
}

function normalizeProject(project) {
  if (!project || typeof project !== "object") return {};
  const allowed = ["category", "serviceType", "title", "priority", "details", "scope", "timeline", "budget", "notes", "mustHaves", "niceToHaves"];
  const result = {};
  for (const key of allowed) {
    if (project[key] !== undefined) result[key] = project[key];
  }
  return result;
}

function normalizeQuoteCard(card) {
  const n = Number.isFinite(Number(card.riskScore)) ? clamp(Number(card.riskScore), 0, 100) : 50;
  card.riskScore = n;
  card.clarityScore = Number.isFinite(Number(card.clarityScore)) ? clamp(Number(card.clarityScore), 0, 100) : 50;
  card.quoteQualityScore = Number.isFinite(Number(card.quoteQualityScore)) ? clamp(Number(card.quoteQualityScore), 0, 100) : Math.round((card.clarityScore + (100 - card.riskScore)) / 2);
  card.riskLevel = n <= 33 ? "low" : n <= 66 ? "medium" : "high";
  card.clarityLevel = card.clarityScore >= 80 ? "high" : card.clarityScore >= 50 ? "medium" : "low";

  for (const key of ["fees", "discounts", "includes", "excludes", "addOns", "confirmed", "unclear", "missingDetails", "riskFlags", "followUpQuestions"]) {
    card[key] = Array.isArray(card[key]) ? card[key].map(String).filter(Boolean).slice(0, 10) : [];
  }

  card.reviewWarning = card.reviewWarning || "Review before saving. AI can misread quote details.";
  return card;
}

function extractOutputText(data) {
  if (data.output_text) return data.output_text;
  const outputs = data.output || [];
  for (const output of outputs) {
    const content = output.content || [];
    for (const part of content) {
      if (part.type === "output_text" && part.text) return part.text;
      if (typeof part.text === "string") return part.text;
    }
  }
  return "";
}

function publicOpenAIError(detail) {
  // Keep enough detail for debugging setup, but avoid dumping huge provider responses.
  if (typeof detail === "string") return detail.slice(0, 1000);
  if (detail?.error?.message) {
    return {
      message: detail.error.message,
      type: detail.error.type || "openai_error",
      code: detail.error.code || ""
    };
  }
  return detail;
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
