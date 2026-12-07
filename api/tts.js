import { TTL_SECONDS } from '../lib/config.js'
import { ApiError, normalizeText, normalizeLanguage, normalizeSpeed } from '../lib/text.js'
import { synthesize } from '../lib/browser.js'
import { mp3ToMp4 } from '../lib/media.js'
import { saveTemp, sweep } from '../lib/store.js'

function params(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  return { ...req.query, ...body }
}

function flag(value) {
  return value === '1' || value === 1 || value === true || value === 'true'
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ ok: false, error: 'method_not_allowed' })
  try {
    if (process.env.API_KEY && req.headers.authorization !== `Bearer ${process.env.API_KEY}`) {
      throw new ApiError(401, 'unauthorized', 'Invalid API key')
    }
    const p = params(req)
    const text = normalizeText(p.text)
    const language = normalizeLanguage(p.language)
    const speed = normalizeSpeed(p.speed)
    const started = Date.now()
    const audio = await synthesize({ text, language, speed })
    const mp4 = await mp3ToMp4(audio.mp3)
    if (!flag(p.json)) {
      res.setHeader('Content-Type', 'video/mp4')
      res.setHeader('Content-Disposition', 'attachment; filename="verity.mp4"')
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).send(mp4)
    }
    const proto = req.headers['x-forwarded-proto'] || 'https'
    const saved = await saveTemp(mp4, `${proto}://${req.headers.host}`)
    sweep()
    return res.status(200).json({
      ok: true,
      url: saved.url,
      format: 'mp4',
      expires_in: TTL_SECONDS,
      expires_at: new Date(saved.exp).toISOString(),
      duration_ms: audio.durationMs,
      text,
      language: language || 'auto',
      speed,
      took_ms: Date.now() - started
    })
  } catch (e) {
    const status = e.status || 500
    return res.status(status).json({ ok: false, error: e.code || 'internal_error', message: e.message })
  }
}
