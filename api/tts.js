import { randomBytes } from 'node:crypto'
import { waitUntil } from '@vercel/functions'
import { ApiError, normalizeText, normalizeLanguage, normalizeSpeed } from '../lib/text.js'
import { runTts, prime, warmup } from '../lib/site.js'
import { summary } from '../lib/proxy.js'
import { audioKey, jobKey, saveAudio, loadAudio } from '../lib/audio.js'

prime()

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
    const p = params(req)
    const started = Date.now()
    if (flag(p.warm)) {
      const warm = await warmup(Math.min(Math.max(Number(p.boot) || 1, 0), 3)).catch(() => false)
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).json({ ok: true, warm, took_ms: Date.now() - started })
    }
    if (process.env.API_KEY && req.headers.authorization !== `Bearer ${process.env.API_KEY}`) {
      throw new ApiError(401, 'unauthorized', 'Invalid API key')
    }
    if (flag(p.limits)) {
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).json({ ok: true, ...(await summary()) })
    }
    prime()
    const proto = req.headers['x-forwarded-proto'] || 'https'
    const base = `${proto}://${req.headers.host}`
    const job = String(p.job || '').replace(/[^\d,]/g, '')
    const px = String(p.px || '').replace(/[^a-f0-9]/g, '').slice(0, 10)
    const ck = /^[a-f0-9]{32}$/.test(String(p.ck || '')) ? String(p.ck) : null
    const wait = Math.min(Math.max(Number(p.wait) || 55, 3), 250)
    const hedge = p.hedge === undefined ? 1 : Math.min(Math.max(Number(p.hedge) || 1, 1), 3)
    let text = null
    let language = null
    let speed = 1
    if (!job) {
      text = normalizeText(p.text)
      language = normalizeLanguage(p.language)
      speed = normalizeSpeed(p.speed)
    }
    const useCache = !job && !off(p.cache) && !flag(p.fresh)
    let key = job ? ck : off(p.cache) ? randomBytes(16).toString('hex') : audioKey(text, language, speed)

    let mp3 = null
    let cached = false
    let via = 'cache'
    let sizes = null
    let meta = { phrase: text, durationMs: null, phraseId: null, timing: null, hedged: 0 }

    if (useCache) {
      try {
        const hit = await loadAudio(key)
        if (hit) {
          mp3 = hit.buf
          cached = true
          sizes = { raw: hit.record.n, stored: hit.record.z.length }
          meta = { ...meta, phrase: hit.record.t || text, durationMs: hit.record.d || null }
        }
      } catch {}
    }

    if (!mp3) {
      const out = await runTts({ text, language, speed, job, waitMs: wait * 1000, hedge, px })
      if (out.pending) {
        const queued = out.info && out.info.created_at && !out.info.started_at
        return res.status(202).json({
          ok: true,
          status: 'processing',
          stage: queued ? 'waiting_in_site_queue' : 'synthesizing',
          job: String(out.phraseId),
          poll_url: `${base}/tts?job=${out.phraseId}&px=${out.proxy}&json=1&wait=55${key ? `&ck=${key}` : ''}`,
          retry_after: 2,
          waited_ms: Date.now() - started,
          queue: out.info,
          notes: out.notes && out.notes.length ? out.notes : undefined
        })
      }
      via = out.via
      mp3 = out.mp3
      key = key || jobKey(out.phraseId)
      meta = { phrase: out.phrase || text, durationMs: out.durationMs, phraseId: out.phraseId, timing: out.timing, hedged: out.hedged || 1 }
      const saving = saveAudio(key, mp3, { t: meta.phrase, l: language, s: speed, d: out.durationMs || 0 })
      if (flag(p.json)) {
        try {
          sizes = await saving
        } catch (e) {
          throw new ApiError(502, 'storage_failed', `Could not store the audio in Firebase (${e.message})`)
        }
      } else {
        waitUntil(saving.catch(() => {}))
      }
    }

    const tm = meta.timing
    const siteQueue = tm ? secs(tm.created_at, tm.started_at) : null
    const siteProcess = tm ? secs(tm.started_at, tm.completed_at) : null
    res.setHeader('X-Verity-Via', via)
    if (key) res.setHeader('X-Verity-Id', key)
    if (!flag(p.json)) {
      res.setHeader('Content-Type', 'audio/mpeg')
      res.setHeader('Content-Disposition', 'attachment; filename="verity.mp3"')
      res.setHeader('Cache-Control', 'no-store')
      if (siteQueue !== null) res.setHeader('X-Verity-Site-Queue-S', String(siteQueue))
      if (siteProcess !== null) res.setHeader('X-Verity-Site-Process-S', String(siteProcess))
      return res.status(200).send(mp3)
    }
    return res.status(200).json({
      ok: true,
      id: key,
      url: `${base}/f?id=${key}`,
      format: 'mp3',
      quality: 'source',
      permanent: true,
      duration_ms: meta.durationMs,
      text: meta.phrase || text,
      language: language || 'auto',
      speed,
      via,
      cached,
      hedged: meta.hedged || undefined,
      phrase_id: meta.phraseId ? String(meta.phraseId) : null,
      raw_bytes: sizes ? sizes.raw : mp3.length,
      stored_bytes: sizes ? sizes.stored : null,
      site_queue_s: siteQueue,
      site_process_s: siteProcess,
      took_ms: Date.now() - started
    })
  } catch (e) {
    const status = e.status || 500
    if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter))
    return res.status(status).json({ ok: false, error: e.code || 'internal_error', message: e.message, retry_after: e.retryAfter || undefined })
  }
}
