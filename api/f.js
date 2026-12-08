import { loadAudio } from '../lib/audio.js'

export default async function handler(req, res) {
  const id = String((req.query && req.query.id) || '')
  if (!/^[a-f0-9]{32}$/.test(id)) return res.status(400).json({ ok: false, error: 'invalid_id' })
  try {
    const hit = await loadAudio(id)
    if (!hit) return res.status(404).json({ ok: false, error: 'not_found' })
    const etag = `"${hit.record.h}"`
    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    if (req.headers['if-none-match'] === etag) return res.status(304).end()
    res.setHeader('Content-Type', 'video/mp4')
    res.setHeader('Content-Disposition', 'attachment; filename="verity.mp4"')
    res.setHeader('Content-Length', String(hit.buf.length))
    return res.status(200).send(hit.buf)
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.code || 'read_failed', message: e.message })
  }
}
