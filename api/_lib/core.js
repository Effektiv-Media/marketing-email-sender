// Shared send logic, used by both the Vercel function (api/send.js)
// and the local dev server (server/dev.js).

/** Replace {{ field }} placeholders with values from `row` (missing -> ''). */
export function renderTemplate(template, row) {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => {
    const v = row[key]
    return v === undefined || v === null ? '' : String(v)
  })
}

/** Distinct {{ field }} names referenced in a string. */
export function extractFields(template) {
  const set = new Set()
  for (const m of template.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) set.add(m[1])
  return [...set]
}

function chunk(arr, size) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const RESEND_BATCH_URL = 'https://api.resend.com/emails/batch'
const BATCH_SIZE = 100 // Resend's per-request maximum.
const REQUEST_TIMEOUT_MS = 30_000
const MAX_RETRIES = 4

// Resend's default rate limit is 2 requests/second. Pace requests so we stay
// under it (with a small margin). Override with RESEND_RATE_LIMIT if your
// account has a higher limit.
const RATE_LIMIT = Math.max(1, Number(process.env.RESEND_RATE_LIMIT) || 2)
const MIN_INTERVAL_MS = Math.ceil(1000 / RATE_LIMIT) + 60

// Loosely categorize a failure so the UI can group/explain it.
function categorize(status, message = '') {
  const m = message.toLowerCase()
  if (status === 429 || m.includes('rate limit')) return 'rate_limited'
  if (status === 401 || status === 403 || m.includes('api key')) return 'auth'
  if (m.includes('domain') || m.includes('not verified') || m.includes('verify')) return 'domain'
  if (m.includes('invalid') && m.includes('email')) return 'invalid_address'
  return 'error'
}

/** Send one batch to Resend, retrying on 429 and transient network errors. */
async function sendBatch(apiKey, payload) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res
    try {
      res = await fetch(RESEND_BATCH_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      // Network error or timeout — back off and retry a few times.
      if (attempt < MAX_RETRIES) {
        await sleep(500 * 2 ** attempt)
        continue
      }
      const msg = err?.name === 'TimeoutError' ? 'Request timed out' : `Network error: ${err?.message || err}`
      return { ok: false, status: 0, error: msg, category: 'error' }
    }

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after'))
      const wait = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000) * (attempt + 1)
      if (attempt < MAX_RETRIES) {
        await sleep(wait)
        continue
      }
      return { ok: false, status: 429, error: 'Rate limited (retries exhausted)', category: 'rate_limited' }
    }

    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const message = data?.message || data?.error?.message || `HTTP ${res.status}`
      return { ok: false, status: res.status, error: message, category: categorize(res.status, message) }
    }
    return { ok: true, ids: Array.isArray(data?.data) ? data.data : [] }
  }
  return { ok: false, status: 0, error: 'Failed after retries', category: 'error' }
}

/**
 * Render and send a campaign via Resend's batch endpoint.
 * Returns a per-recipient report; never throws on individual failures.
 */
export async function runSend({
  apiKey,
  from,
  replyTo,
  subject = '',
  html,
  recipients,
  emailField = 'email',
}) {
  const results = []
  const valid = []
  const seen = new Set()
  let skippedDuplicates = 0

  for (const row of recipients) {
    const to = (row[emailField] ?? '').toString().trim()
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      results.push({ email: to, status: 'failed', error: 'Invalid email address', category: 'invalid_address' })
      continue
    }
    const key = to.toLowerCase()
    if (seen.has(key)) {
      skippedDuplicates++
      results.push({ email: to, status: 'skipped', error: 'Duplicate address', category: 'duplicate' })
      continue
    }
    seen.add(key)
    valid.push({ to, row })
  }

  const batches = chunk(valid, BATCH_SIZE)
  for (let i = 0; i < batches.length; i++) {
    // Throttle between requests to respect Resend's rate limit.
    if (i > 0) await sleep(MIN_INTERVAL_MS)

    const group = batches[i]
    const payload = group.map(({ to, row }) => {
      const email = {
        from,
        to,
        subject: renderTemplate(subject, row),
        html: renderTemplate(html, row),
      }
      if (replyTo) email.reply_to = replyTo
      return email
    })

    const result = await sendBatch(apiKey, payload)
    if (result.ok) {
      group.forEach(({ to }, idx) => {
        results.push({ email: to, status: 'sent', id: result.ids[idx]?.id })
      })
    } else {
      group.forEach(({ to }) => {
        results.push({ email: to, status: 'failed', error: result.error, category: result.category })
      })
    }
  }

  const sent = results.filter((r) => r.status === 'sent').length
  const failed = results.filter((r) => r.status === 'failed').length
  return { total: recipients.length, sent, failed, skippedDuplicates, results }
}

/** Express/Vercel-shared request handler for POST /api/send. */
export async function handleSend(req, res) {
  const body = req.body || {}
  const { apiKey, from, html, recipients } = body

  if (!apiKey) return res.status(400).json({ error: 'Missing Resend API key' })
  if (typeof apiKey !== 'string' || !apiKey.startsWith('re_'))
    return res.status(400).json({ error: 'That doesn\'t look like a Resend API key (should start with "re_").' })
  if (!from) return res.status(400).json({ error: 'Missing "from" address' })
  if (!html) return res.status(400).json({ error: 'Missing email HTML' })
  if (!Array.isArray(recipients) || recipients.length === 0)
    return res.status(400).json({ error: 'No recipients' })

  try {
    const report = await runSend(body)
    return res.status(200).json(report)
  } catch (err) {
    return res.status(500).json({ error: String(err?.message || err) })
  }
}
