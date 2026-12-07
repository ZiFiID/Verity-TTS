import { timingSafeEqual } from 'node:crypto'
import { getSolvePage } from '../lib/browser.js'

function authorized(req) {
  const key = process.env.VERITY_ADMIN_KEY
  const given = (req.query && req.query.key) || (req.headers.authorization || '').replace(/^Bearer /, '')
  if (!key || !given) return false
  const a = Buffer.from(String(given))
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' })
  const q = req.query || {}
  const path = String(q.path || '')
  if (!path.startsWith('/api/v1/')) return res.status(400).json({ ok: false, error: 'path_must_start_with_/api/v1/' })
  try {
    const page = await getSolvePage()
    await new Promise((r) => setTimeout(r, Math.min(Number(q.pre) || 4000, 30000)))
    const out = await page.evaluate(async (p) => {
      const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '')
      const r = await fetch(p, { headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'X-XSRF-TOKEN': xsrf } })
      return { status: r.status, text: (await r.text()).slice(0, 6000) }
    }, path)
    return res.status(200).json({ ok: true, ...out })
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'peek_error', message: e.message })
  }
}
