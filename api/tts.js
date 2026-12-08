import { TTL_SECONDS } from '../lib/config.js'
import { ApiError, normalizeText, normalizeLanguage, normalizeSpeed } from '../lib/text.js'
import { runTts } from '../lib/site.js'
import { mp3ToMp4 } from '../lib/media.js'
import { saveTemp, sweep } from '../lib/store.js'
import { cacheKey, readCache, writeCache } from '../lib/cache.js'

function params(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  return { ...req.query, ...body }
}

function flag(value) {
  return value === '1' || value === 1 || value === true || value === 'true'
}

function off(value) {
  return value === '0' || value === 0 || value === false || value === 'false'
}

function secs(a, b) {
  if (!a || !b) return null
  const n = Math.round((Date.parse(b) - Date.parse(a)) / 1000)
  return Number.isFinite(n) ? Math.max(0, n) : null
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
    const started = Date.now()
    const proto = req.headers['x-forwarded-proto'] || 'https'
    const base = `${proto}://${req.headers.host}`
    const job = String(p.job || '').replace(/[^\d,]/g, '')
    const wait = Math.min(Math.max(Number(p.wait) || 55, 3), 250)
    const hedge = p.hedge === undefined ? 2 : Math.min(Math.max(Number(p.hedge) || 1, 1), 3)
    let text = null
    let language = null
    let speed = 1
    if (!job) {
      text = normalizeText(p.text)
      language = normalizeLanguage(p.language)
      speed = normalizeSpeed(p.speed)
    }
    const useCache = !job && !off(p.cache) && !flag(p.fresh)
    const key = useCache ? cacheKey(text, language, speed) : null
    let audio = null
    let cached = false
    if (useCache) {
      const hit = await readCache(key)
      if (hit) {
        audio = { mp3: hit, durationMs: null, via: 'cache', phraseId: null, phrase: text }
        cached = true
      }
    }
    if (!audio) {
      const out = await runTts({ text, language, speed, job, waitMs: wait * 1000, hedge })
      if (out.pending) {
        const queued = out.info && out.info.created_at && !out.info.started_at
        return res.status(202).json({
          ok: true,
          status: 'processing',
          stage: queued ? 'waiting_in_site_queue' : 'synthesizing',
          job: String(out.phraseId),
          poll_url: `${base}/tts?job=${out.phraseId}&json=1&wait=55`,
          retry_after: 2,
          waited_ms: Date.now() - started,
          queue: out.info,
          notes: out.notes && out.notes.length ? out.notes : undefined
        })
      }
      audio = out
      if (useCache) await writeCache(key, out.mp3)
    }
    const mp4 = await mp3ToMp4(audio.mp3)
    const tm = audio.timing || null
    const siteQueue = tm ? secs(tm.created_at, tm.started_at) : null
    const siteProcess = tm ? secs(tm.started_at, tm.completed_at) : null
    res.setHeader('X-Verity-Via', audio.via)
    if (!flag(p.json)) {
      res.setHeader('Content-Type', 'video/mp4')
      res.setHeader('Content-Disposition', 'attachment; filename="verity.mp4"')
      res.setHeader('Cache-Control', 'no-store')
      if (siteQueue !== null) res.setHeader('X-Verity-Site-Queue-S', String(siteQueue))
      if (siteProcess !== null) res.setHeader('X-Verity-Site-Process-S', String(siteProcess))
      return res.status(200).send(mp4)
    }
    const saved = await saveTemp(mp4, base)
    sweep()
    return res.status(200).json({
      ok: true,
      url: saved.url,
      format: 'mp4',
      expires_in: TTL_SECONDS,
      expires_at: new Date(saved.exp).toISOString(),
      duration_ms: audio.durationMs,
      text: audio.phrase || text,
      language: language || 'auto',
      speed,
      via: audio.via,
      cached,
      hedged: audio.hedged || 1,
      phrase_id: audio.phraseId ? String(audio.phraseId) : null,
      site_queue_s: siteQueue,
      site_process_s: siteProcess,
      took_ms: Date.now() - started
    })
  } catch (e) {
    const status = e.status || 500
    return res.status(status).json({ ok: false, error: e.code || 'internal_error', message: e.message })
  }
}
