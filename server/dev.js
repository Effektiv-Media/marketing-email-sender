// Local dev API server. In production these routes run as Vercel
// serverless functions (see /api). This just lets `npm run dev` work
// without the Vercel CLI by reusing the same handler.
import express from 'express'
import cors from 'cors'
import { handleSend } from '../api/_lib/core.js'

const app = express()
const PORT = process.env.PORT || 3001

app.use(cors())
app.use(express.json({ limit: '10mb' }))

app.post('/api/send', handleSend)

app.listen(PORT, () => {
  console.log(`Dev API on http://localhost:${PORT}  (proxied from Vite at /api)`)
})
