import { handleSend } from './_lib/core.js'

// Vercel serverless function: POST /api/send
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  return handleSend(req, res)
}
