# Marketing Email Sender

A simple, manual email blaster. Drop in an HTML email and a CSV of recipients,
paste a [Resend](https://resend.com) API key, and send. Supports `{{merge}}`
fields pulled from your CSV columns.

The API key is **never stored** — you paste it each time you run a send.

## How it works

- **Frontend** (Vite + React): drag-drop your `email.html` and `recipients.csv`,
  fill in From / Subject / key, preview the first recipient, send a test, then blast.
- **Backend** (`/api/send`): renders `{{fields}}` per recipient and sends via
  Resend's [batch endpoint](https://resend.com/docs/api-reference/emails/send-batch-emails)
  (up to 100 emails per request). Runs as an Express server locally and as a
  Vercel serverless function in production — same code (`api/_lib/core.js`).

## Run locally

```bash
npm install
npm run dev
```

This starts Vite (the UI) **and** a local API server, with `/api` proxied to it.
Open the URL Vite prints (usually http://localhost:5173).

Try it with the files in `samples/` (`email.html` + `recipients.csv`).

## Using it

1. **Paste** your HTML email and recipients directly into the text boxes — or drop
   / load a file into them. Recipients can be a full CSV (first row = column
   headers) **or** a plain list of emails (one per line, or comma-separated).
2. Pick the **email column** (auto-detected; only shown for multi-column CSVs).
3. Set **From** (must be a verified Resend domain, e.g. `You <hi@yourdomain.com>`),
   **Subject** (can use `{{merge}}` fields too), and paste your **Resend API key**.
4. Use **Send test** to mail one address first (it renders with the first CSV row's data).
5. Hit **Send** to send to everyone. Failures are listed and exportable as `failed.csv`.

### Merge fields

Put `{{column}}` anywhere in the HTML or subject. Example CSV:

```csv
email,name,company
alice@example.com,Alice,Acme
```

`Hi {{name}} from {{company}}` → `Hi Alice from Acme`. Missing columns render blank
(the UI highlights merge fields that don't match a CSV column).

## Deploy to Vercel

```bash
npm i -g vercel   # if needed
vercel
```

Vercel auto-detects Vite for the frontend and serves `api/*.js` as serverless
functions — no extra config. `vercel.json` sets the function timeout to 60s.

## Rate limits & results

- Sends are **throttled to Resend's default 2 requests/sec** (each request is a
  batch of up to 100 emails). 429 responses are retried with backoff, and network
  errors / timeouts retry too. If your account has a higher limit, set
  `RESEND_RATE_LIMIT` (e.g. `RESEND_RATE_LIMIT=10`).
- Duplicate addresses (case-insensitive) are skipped automatically.
- The result view breaks every recipient into **sent / failed / skipped** with the
  reason (auth, domain not verified, invalid address, rate limited, …) and the
  Resend message id for sent ones. Export `results.csv` (everything) or `failed.csv`.

**Notes for production:**
- The key is entered in the browser and sent to your own `/api/send` over HTTPS;
  it isn't persisted anywhere.
- Serverless functions have a time limit (60s here). Each Resend batch of 100 is
  one quick request, so a few thousand recipients is fine. For very large lists,
  split the CSV or move to a background/queue approach.
- Sending requires a **verified domain** in Resend for the From address.
```
