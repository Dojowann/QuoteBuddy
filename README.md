# QuoteBuddy — Best Worker Package

This package includes a GitHub-ready frontend and a hardened Cloudflare Worker for QuoteBuddy AI Quote Detect.

## Files

- `index.html` — QuoteBuddy frontend. The AI endpoint is currently a placeholder.
- `worker.js` — improved Cloudflare Worker backend for AI Quote Detect.
- `wrangler.toml` — optional Worker config if you use Wrangler/terminal.
- `.gitignore` — keeps secret/env files out of GitHub.
- `ENDPOINT_PLACEHOLDER.txt` — reminder of the placeholder to replace later.

## What is improved in this Worker

- Better CORS handling.
- `GET /health` endpoint for debugging.
- Clear `POST /parse-quote` requirement.
- Request size guard.
- Optional origin lock with `ALLOWED_ORIGIN`.
- Optional shared-token guard with `REQUIRE_QUOTEBUDDY_TOKEN` and `QUOTEBUDDY_TOKEN`.
- Cleaner OpenAI error messages.
- Stronger decision-workspace prompt.
- Structured JSON output for:
  - confirmed facts
  - unclear items
  - risk flags
  - missing details
  - follow-up questions
  - quote quality score
  - clarity/risk scores
  - summary
  - bestFor

## No-terminal Cloudflare Worker setup

1. In Cloudflare, go to **Workers & Pages**.
2. Create a new **Worker**.
3. Open **Edit Code**.
4. Delete the starter code.
5. Paste the full contents of `worker.js`.
6. Click **Save and Deploy**.

## Add your OpenAI key

In the Worker settings, add a **Secret** named exactly:

```text
OPENAI_API_KEY
```

Do not put your OpenAI key in GitHub, `index.html`, `worker.js`, or `wrangler.toml`.

## Optional settings

In Cloudflare Worker **Variables and Secrets**, you can add:

```text
OPENAI_MODEL = gpt-4o-mini
ALLOWED_ORIGIN = *
```

For production, set `ALLOWED_ORIGIN` to your real site, for example:

```text
ALLOWED_ORIGIN = https://your-site.pages.dev
```

For stricter protection later, you can also use:

```text
REQUIRE_QUOTEBUDDY_TOKEN = true
QUOTEBUDDY_TOKEN = some-random-secret-value
```

Only turn this on after the frontend is updated to send `X-QuoteBuddy-Token`.

## Test the Worker

Open:

```text
https://your-worker.your-subdomain.workers.dev/health
```

You should see JSON like:

```json
{
  "ok": true,
  "service": "quotebuddy-ai-detect",
  "endpoint": "/parse-quote",
  "hasOpenAISecret": true,
  "model": "gpt-4o-mini"
}
```

Then open:

```text
https://your-worker.your-subdomain.workers.dev/parse-quote
```

You should see:

```json
{"error":"Use POST /parse-quote"}
```

That is good. The browser sends GET, while the site sends POST.

## Frontend endpoint placeholder

`index.html` currently contains:

```text
https://quotebuddy.michaellea1234.workers.dev/parse-quote
```

After you create your new Worker, send the endpoint ending in `/parse-quote`, for example:

```text
https://your-worker.your-subdomain.workers.dev/parse-quote
```

Then replace the placeholder in `index.html` or ask for a final package with it embedded.
