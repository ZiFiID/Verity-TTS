import { verify, readTemp, dropTemp } from '../lib/store.js'

export default async function handler(req, res) {
  const { id, exp, sig } = req.query
  if (!verify(id, exp, sig)) return res.status(403).json({ ok: false, error: 'invalid_signature' })
  if (Date.now() > Number(exp)) {
    await dropTemp(id)
    return res.status(410).json({ ok: false, error: 'expired' })
  }
  try {
    const mp4 = await readTemp(id)
    res.setHeader('Content-Type', 'video/mp4')
    res.setHeader('Content-Disposition', 'attachment; filename="verity.mp4"')
    res.setHeader('Cache-Control', 'private, no-store')
    return res.status(200).send(mp4)
  } catch {
    return res.status(404).json({ ok: false, error: 'not_found' })
  }
}
