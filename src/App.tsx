import { useMemo, useRef, useState } from 'react'
import Papa from 'papaparse'
import './App.css'

type Row = Record<string, string>

type Status = 'sent' | 'failed' | 'skipped'
type SendResult = { email: string; status: Status; error?: string; category?: string; id?: string }
type Report = {
  total: number
  sent: number
  failed: number
  skippedDuplicates: number
  results: SendResult[]
}

type Filter = 'all' | 'sent' | 'failed' | 'skipped'

const FIELD_RE = /\{\{\s*([\w.-]+)\s*\}\}/g

function extractFields(...templates: string[]): string[] {
  const set = new Set<string>()
  for (const t of templates) for (const m of t.matchAll(FIELD_RE)) set.add(m[1])
  return [...set]
}

function render(template: string, row: Row): string {
  return template.replace(FIELD_RE, (_, key: string) => row[key] ?? '')
}

/** Parse pasted/loaded recipients: either a CSV with headers, or a plain
 *  list of emails (one per line or comma-separated). */
function parseRecipients(text: string): { rows: Row[]; columns: string[]; emailField: string } {
  const trimmed = text.trim()
  if (!trimmed) return { rows: [], columns: [], emailField: 'email' }

  const firstLine = trimmed.split(/\r?\n/)[0]
  const looksLikeCsv = trimmed.includes(',') && trimmed.includes('\n') && !firstLine.includes('@')

  if (looksLikeCsv) {
    const res = Papa.parse<Row>(trimmed, { header: true, skipEmptyLines: true })
    const columns = res.meta.fields ?? []
    const emailField = columns.find((c) => /e-?mail/i.test(c)) ?? columns[0] ?? 'email'
    return { rows: res.data, columns, emailField }
  }

  // Plain list mode: split on newlines or commas.
  const emails = trimmed.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
  return { rows: emails.map((e) => ({ email: e })), columns: ['email'], emailField: 'email' }
}

export default function App() {
  const [html, setHtml] = useState('')
  const [csvText, setCsvText] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [columns, setColumns] = useState<string[]>([])
  const [emailField, setEmailField] = useState('email')

  const [from, setFrom] = useState('')
  const [replyTo, setReplyTo] = useState('')
  const [subject, setSubject] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [testAddress, setTestAddress] = useState('')

  const [busy, setBusy] = useState<false | 'send' | 'test'>(false)
  const [report, setReport] = useState<Report | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [error, setError] = useState('')

  const htmlInput = useRef<HTMLInputElement>(null)
  const csvInput = useRef<HTMLInputElement>(null)

  const fields = useMemo(() => extractFields(html, subject), [html, subject])
  const missingFields = useMemo(() => fields.filter((f) => !columns.includes(f)), [fields, columns])
  const previewRow = rows[0] ?? {}
  const previewHtml = useMemo(() => render(html, previewRow), [html, previewRow])

  const validRecipients = useMemo(
    () => rows.filter((r) => (r[emailField] ?? '').includes('@')),
    [rows, emailField],
  )

  function updateRecipients(text: string) {
    setCsvText(text)
    try {
      const parsed = parseRecipients(text)
      setRows(parsed.rows)
      setColumns(parsed.columns)
      setEmailField(parsed.emailField)
      setError('')
    } catch {
      setRows([])
      setColumns([])
      setError("Couldn't parse that recipient list. Paste a CSV with headers, or one email per line.")
    }
  }

  async function loadHtmlFile(file: File) {
    const text = await file.text()
    setHtml(text)
    if (!subject) setSubject(file.name.replace(/\.html?$/i, ''))
  }

  async function loadCsvFile(file: File) {
    updateRecipients(await file.text())
  }

  function onDropFile(handler: (f: File) => void) {
    return (e: React.DragEvent) => {
      const file = e.dataTransfer.files[0]
      if (file) {
        e.preventDefault()
        handler(file)
      }
    }
  }

  async function post(recipients: Row[]) {
    let res: Response
    try {
      res = await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, from, replyTo, subject, html, recipients, emailField }),
      })
    } catch {
      throw new Error("Couldn't reach the API. Is the server running? Start it with `npm run dev`.")
    }

    // Read as text first so an empty/HTML error body doesn't throw a cryptic
    // "Unexpected end of JSON input".
    const text = await res.text()
    let data: Report & { error?: string }
    try {
      data = text ? JSON.parse(text) : ({} as Report)
    } catch {
      throw new Error(
        `API returned a non-JSON response (HTTP ${res.status}). The API server may not be running — start it with \`npm run dev\`.`,
      )
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    return data as Report
  }

  async function handleTest() {
    setError('')
    setReport(null)
    setFilter('all')
    if (!testAddress.includes('@')) return setError('Enter a valid test address.')
    setBusy('test')
    try {
      // Use the first recipient's data so {{merge}} fields render in the test.
      const recipient: Row = { ...previewRow, [emailField]: testAddress }
      setReport(await post([recipient]))
    } catch (e) {
      setError(String((e as Error).message))
    } finally {
      setBusy(false)
    }
  }

  async function handleSend() {
    setError('')
    setReport(null)
    setFilter('all')
    if (!confirm(`Send to ${validRecipients.length} recipients?`)) return
    setBusy('send')
    try {
      setReport(await post(rows))
    } catch (e) {
      setError(String((e as Error).message))
    } finally {
      setBusy(false)
    }
  }

  function downloadCsv(name: string, results: SendResult[]) {
    const esc = (s: string) => `"${(s ?? '').replace(/"/g, '""')}"`
    const csv =
      'email,status,category,id,error\n' +
      results
        .map((r) => [r.email, r.status, r.category ?? '', r.id ?? '', r.error ?? ''].map(esc).join(','))
        .join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }

  const ready = html && validRecipients.length > 0 && from && apiKey && subject

  // Resend's default limit is 2 req/sec; ~100 recipients per request.
  const batches = Math.ceil(validRecipients.length / 100)
  const estSeconds = batches > 1 ? Math.round((batches - 1) * 0.56) : 0

  const filtered = report
    ? report.results.filter((r) => filter === 'all' || r.status === filter)
    : []

  return (
    <div className="app">
      <header>
        <h1>Marketing Email Sender</h1>
        <p className="sub">Paste (or drop) an HTML email + your recipients, paste your Resend key, send.</p>
      </header>

      <div className="grid">
        <section className="panel">
          <div className="lbl">
            <h2>1 · Email HTML</h2>
            <button className="link" onClick={() => htmlInput.current?.click()}>load .html file</button>
            <input ref={htmlInput} type="file" accept=".html,.htm,text/html" hidden
              onChange={(e) => e.target.files?.[0] && loadHtmlFile(e.target.files[0])} />
          </div>
          <textarea
            className="code"
            value={html}
            onChange={(e) => setHtml(e.target.value)}
            onDrop={onDropFile(loadHtmlFile)}
            placeholder="Paste your email HTML here — or drop / load an .html file."
            spellCheck={false}
          />

          <div className="lbl">
            <h2>2 · Recipients</h2>
            <button className="link" onClick={() => csvInput.current?.click()}>load .csv file</button>
            <input ref={csvInput} type="file" accept=".csv,text/csv" hidden
              onChange={(e) => e.target.files?.[0] && loadCsvFile(e.target.files[0])} />
          </div>
          <textarea
            className="code small"
            value={csvText}
            onChange={(e) => updateRecipients(e.target.value)}
            onDrop={onDropFile(loadCsvFile)}
            placeholder={'Paste a CSV with headers:\n\nemail,name,company\nalice@example.com,Alice,Acme\n\n…or just one email per line.'}
            spellCheck={false}
          />
          {rows.length > 0 && (
            <p className="hint">
              {rows.length} rows · <b className={validRecipients.length ? 'ok' : 'bad'}>{validRecipients.length} valid</b>
              {columns.length > 1 && (
                <>
                  {' · email column: '}
                  <select className="inline" value={emailField} onChange={(e) => setEmailField(e.target.value)}>
                    {columns.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </>
              )}
            </p>
          )}

          <h2>3 · Details</h2>
          <label className="field"><span>From</span>
            <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="You <hello@yourdomain.com>" />
          </label>
          <label className="field"><span>Reply-To (optional)</span>
            <input value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="reply@yourdomain.com" />
          </label>
          <label className="field"><span>Subject</span>
            <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Hi {{name}}, news inside" />
          </label>
          <label className="field"><span>Resend API key</span>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="re_..." autoComplete="off" />
          </label>

          {fields.length > 0 && (
            <p className="hint">
              Merge fields:{' '}
              {fields.map((f) => (
                <code key={f} className={missingFields.includes(f) ? 'bad' : 'ok'}>{`{{${f}}}`}</code>
              ))}
              {missingFields.length > 0 && <em> — highlighted ones aren't columns in your list (they'll be blank).</em>}
            </p>
          )}

          <div className="actions">
            <div className="testrow">
              <input value={testAddress} onChange={(e) => setTestAddress(e.target.value)} placeholder="you@example.com" />
              <button onClick={handleTest} disabled={!!busy || !html || !from || !apiKey || !subject}>
                {busy === 'test' ? 'Sending…' : 'Send test'}
              </button>
            </div>
            <button className="primary" onClick={handleSend} disabled={!ready || !!busy}>
              {busy === 'send'
                ? 'Sending…'
                : `Send to ${validRecipients.length} recipient${validRecipients.length === 1 ? '' : 's'}`}
            </button>
            {busy === 'send' && estSeconds > 2 && (
              <p className="hint">Sending {batches} batches at ~2/sec to respect Resend's rate limit — about {estSeconds}s. Keep this tab open.</p>
            )}
            {!busy && estSeconds > 2 && (
              <p className="hint">≈ {batches} batches, ~{estSeconds}s (throttled to Resend's 2 req/sec limit).</p>
            )}
          </div>

          {error && <p className="error">{error}</p>}
        </section>

        <section className="panel">
          <h2>Preview {rows.length > 0 && <span className="muted">(first recipient)</span>}</h2>
          {html
            ? <iframe className="preview" title="preview" srcDoc={previewHtml} />
            : <div className="empty">Paste or load HTML to preview it here.</div>}
        </section>
      </div>

      {report && (
        <section className="panel report">
          <div className="lbl">
            <h2>Result</h2>
            <div className="dlrow">
              <button className="link" onClick={() => downloadCsv('results.csv', report.results)}>download results.csv</button>
              {report.failed > 0 && (
                <button className="link" onClick={() => downloadCsv('failed.csv', report.results.filter((r) => r.status === 'failed'))}>failed.csv</button>
              )}
            </div>
          </div>

          <div className="stats">
            <span className="stat ok">{report.sent} sent</span>
            <span className={`stat ${report.failed ? 'bad' : 'muted'}`}>{report.failed} failed</span>
            {report.skippedDuplicates > 0 && (
              <span className="stat warn">{report.skippedDuplicates} duplicate{report.skippedDuplicates === 1 ? '' : 's'} skipped</span>
            )}
          </div>

          <div className="tabs">
            {(['all', 'sent', 'failed', 'skipped'] as Filter[]).map((f) => {
              const n = f === 'all' ? report.results.length : report.results.filter((r) => r.status === f).length
              return (
                <button key={f} className={`tab ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
                  {f[0].toUpperCase() + f.slice(1)} <span className="count">{n}</span>
                </button>
              )
            })}
          </div>

          <div className="results">
            <table>
              <tbody>
                {filtered.map((r, i) => (
                  <tr key={i}>
                    <td className={`badge ${r.status}`}>{r.status}</td>
                    <td className="email"><code>{r.email || '(blank)'}</code></td>
                    <td className="detail">
                      {r.status === 'sent'
                        ? <span className="muted">{r.id ?? 'queued'}</span>
                        : <span className="bad">{r.error}</span>}
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr><td colSpan={3} className="muted" style={{ padding: '12px' }}>Nothing here.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
