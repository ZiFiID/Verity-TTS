import { randomBytes } from 'node:crypto'
import { ApiError, normalizeText, normalizeLanguage, normalizeSpeed } from '../lib/text.js'
import { runTts } from '../lib/site.js'
import { mp3ToMp4 } from '../lib/media.js'
import { audioKey, jobKey, saveAudio, loadAudio } from '../lib/audio.js'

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
    const ck = /^[a-f0-9]{32}$/.test(String(p.ck || '')) ? String(p.ck) : null
    const hd = String(p.quality || '').toLowerCase() === 'hd'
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
    let key = job ? ck : off(p.cache) ? randomBytes(16).toString('hex') : audioKey(text, language, speed, hd)

    let mp4 = null
    let cached = false
    let via = 'cache'
    let sizes = null
    let meta = { phrase: text, durationMs: null, phraseId: null, timing: null, hedged: 0 }

    if (useCache) {
      try {
        const hit = await loadAudio(key)
        if (hit) {
          mp4 = hit.buf
          cached = true
          sizes = { raw: hit.record.n, stored: hit.record.z.length }
          meta = { ...meta, phrase: hit.record.t || text, durationMs: hit.record.d || null }
        }
      } catch {}
    }

    if (!mp4) {
      const out = await runTts({ text, language, speed, job, waitMs: wait * 1000, hedge })
      if (out.pending) {
        const queued = out.info && out.info.created_at && !out.info.started_at
        return res.status(202).json({
          ok: true,
          status: 'processing',
          stage: queued ? 'waiting_in_site_queue' : 'synthesizing',
          job: String(out.phraseId),
          poll_url: `${base}/tts?job=${out.phraseId}&json=1&wait=55${key ? `&ck=${key}` : ''}${hd ? '&quality=hd' : ''}`,
          retry_after: 2,
          waited_ms: Date.now() - started,
          queue: out.info,
          notes: out.notes && out.notes.length ? out.notes : undefined
        })
      }
      via = out.via
      mp4 = await mp3ToMp4(out.mp3, { hd })
      key = key || jobKey(out.phraseId)
      meta = { phrase: out.phrase || text, durationMs: out.durationMs, phraseId: out.phraseId, timing: out.timing, hedged: out.hedged || 1 }
      try {
        sizes = await saveAudio(key, mp4, { t: meta.phrase, l: language, s: speed, d: out.durationMs || 0 })
      } catch (e) {
        if (flag(p.json)) throw new ApiError(502, 'storage_failed', `Could not store the audio in Firebase (${e.message})`)
      }
    }

    const tm = meta.timing
    const siteQueue = tm ? secs(tm.created_at, tm.started_at) : null
    const siteProcess = tm ? secs(tm.started_at, tm.completed_at) : null
    res.setHeader('X-Verity-Via', via)
    if (key) res.setHeader('X-Verity-Id', key)
    if (!flag(p.json)) {
      res.setHeader('Content-Type', 'video/mp4')
      res.setHeader('Content-Disposition', 'attachment; filename="verity.mp4"')
      res.setHeader('Cache-Control', 'no-store')
      if (siteQueue !== null) res.setHeader('X-Verity-Site-Queue-S', String(siteQueue))
      if (siteProcess !== null) res.setHeader('X-Verity-Site-Process-S', String(siteProcess))
      return res.status(200).send(mp4)
    }
    return res.status(200).json({
      ok: true,
      id: key,
      url: `${base}/f?id=${key}`,
      format: 'mp4',
      quality: hd ? 'hd' : 'compact',
      permanent: true,
      duration_ms: meta.durationMs,
      text: meta.phrase || text,
      language: language || 'auto',
      speed,
      via,
      cached,
      hedged: meta.hedged || undefined,
      phrase_id: meta.phraseId ? String(meta.phraseId) : null,
      raw_bytes: sizes ? sizes.raw : mp4.length,
      stored_bytes: sizes ? sizes.stored : null,
      site_queue_s: siteQueue,
      site_process_s: siteProcess,
      took_ms: Date.now() - started
    })
  } catch (e) {
    const status = e.status || 500
    return res.status(status).json({ ok: false, error: e.code || 'internal_error', message: e.message })
  }
}
