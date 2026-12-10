import { randomBytes } from 'node:crypto'
import { waitUntil } from '@vercel/functions'
import { ApiError, normalizeText, normalizeLanguage, normalizeSpeed } from '../lib/text.js'
import { runTts, prime, warmup } from '../lib/site.js'
import { summary } from '../lib/proxy.js'
import { audioKey, jobKey, fxKey, saveAudio, loadAudio } from '../lib/audio.js'
import { parseVoice } from '../lib/voice.js'
import { boardScope } from '../lib/config.js'
import { parseFx, applyFx } from '../lib/fx.js'

const SITE_SPEEDS = [0.8, 1, 1.2]
const FX_KEYS = ['voice', 'board', 'speed', 'pitch', 'tempo', 'rate', 'volume', 'gain_db', 'bass', 'treble', 'mid', 'lowpass', 'highpass', 'echo', 'echo_delay', 'reverb', 'chorus', 'tremolo', 'vibrato', 'distortion', 'fade_in', 'fade_out', 'pad_start', 'pad_end', 'sample_rate', 'bitrate', 'trim_db', 'normalize', 'trim', 'reverse', 'mono', 'robot', 'telephone', 'whisper', 'af', 'retries', 'race', 'hedge']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function carry(p) {
  return FX_KEYS.filter((k) => p[k] !== undefined && p[k] !== '').map((k) => `&${k}=${encodeURIComponent(String(p[k]))}`).join('')
}

async function withRetry(opts, retries, started) {
  let avoid = []
  let last
  for (let i = 0; i <= retries; i++) {
    try {
      return await boardScope.run({ board: opts.board }, () => runTts({ ...opts, avoid }))
    } catch (e) {
      last = e
      const m = e && e.code === 'queue_failed' && String(e.message).match(/queue the phrase \((\d{3}) ?([^\[]*)/)
      if (m && m[1] === '404') throw new ApiError(404, 'voice_not_found', 'This voice/board was not found on 101soundboards or has no TTS')
      if (m && (m[1] === '422' || m[1] === '400')) throw new ApiError(400, 'site_rejected', `The voice site rejected the phrase: ${m[2].trim().slice(0, 200)}`)
      const status = e && e.status ? e.status : 500
      const transient = status >= 500 || (status === 429 && (e.retryAfter || 0) <= 10)
      if (!transient || i === retries || Date.now() - started > 200000) throw e
      if (e && Array.isArray(e.tried)) avoid = [...new Set([...avoid, ...e.tried])]
      await sleep(Math.min(200 * 2 ** i, 1500))
    }
  }
  throw last
}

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
    const race = p.race === undefined ? 3 : Math.min(Math.max(Math.floor(Number(p.race)) || 1, 1), 5)
    const voice = parseVoice(p.voice ?? p.board)
    const retries = p.retries === undefined ? 3 : Math.min(Math.max(Math.floor(Number(p.retries)) || 0, 0), 5)
    let text = null
    let language = null
    let speed = 1
    let wanted = normalizeSpeed(p.speed)
    let fx = parseFx(p)
    if (!SITE_SPEEDS.includes(wanted)) {
      fx = { ...(fx || {}), tempo: Math.min(Math.max(Math.round(wanted * ((fx && fx.tempo) || 1) * 1000) / 1000, 0.25), 4) }
    } else speed = wanted
    if (!job) {
      text = normalizeText(p.text)
      language = normalizeLanguage(p.language)
    }
    const useCache = !job && !off(p.cache) && !flag(p.fresh)
    let key = job ? ck : off(p.cache) ? randomBytes(16).toString('hex') : audioKey(text, language, speed, voice.id)
    let finalKey = null
    let fxMp3 = null
    const t = { cache_ms: 0, queue_ms: null, synth_ms: null, download_ms: null, lanes: null, fx_ms: null, save_ms: null }
    let baseHit = null
    if (useCache) {
      const c0 = Date.now()
      const [fh, bh] = await Promise.all([
        fx ? loadAudio(fxKey(key, fx)).catch(() => null) : null,
        loadAudio(key).catch(() => null)
      ])
      fxMp3 = fh || null
      baseHit = bh || null
      t.cache_ms = Date.now() - c0
    }

    let mp3 = null
    let cached = false
    let via = 'cache'
    let sizes = null
    let meta = { phrase: text, durationMs: null, phraseId: null, timing: null, hedged: 0 }

    if (fxMp3) {
      mp3 = fxMp3.buf
      cached = true
      sizes = { raw: fxMp3.record.n, stored: fxMp3.record.z.length }
      meta = { ...meta, phrase: fxMp3.record.t || text, durationMs: fxMp3.record.d || null }
    } else if (baseHit) {
      mp3 = baseHit.buf
      cached = true
      sizes = { raw: baseHit.record.n, stored: baseHit.record.z.length }
      meta = { ...meta, phrase: baseHit.record.t || text, durationMs: baseHit.record.d || null }
    }

    if (!mp3) {
      const out = await withRetry({ text, language, speed, job, waitMs: wait * 1000, hedge, px, race, board: voice.id }, job ? 0 : retries, started)
      if (out.pending) {
        const queued = out.info && out.info.created_at && !out.info.started_at
        return res.status(202).json({
          ok: true,
          status: 'processing',
          stage: queued ? 'waiting_in_site_queue' : 'synthesizing',
          job: String(out.phraseId),
          poll_url: `${base}/tts?job=${out.phraseId}&px=${out.proxy}&json=1&wait=55${key ? `&ck=${key}` : ''}${carry(p)}`,
          retry_after: 2,
          waited_ms: Date.now() - started,
          stages: out.stage || undefined,
          queue: out.info,
          notes: out.notes && out.notes.length ? out.notes : undefined
        })
      }
      via = out.via
      mp3 = out.mp3
      key = key || jobKey(out.phraseId)
      meta = { phrase: out.phrase || text, durationMs: out.durationMs, phraseId: out.phraseId, timing: out.timing, hedged: out.hedged || 1 }
      if (out.stage) Object.assign(t, out.stage)
      const saving = saveAudio(key, mp3, { t: meta.phrase, l: language, s: speed, d: out.durationMs || 0, b: voice.id })
      if (flag(p.json) && !fx) {
        const s0 = Date.now()
        try {
          sizes = await saving
        } catch (e) {
          throw new ApiError(502, 'storage_failed', `Could not store the audio in Firebase (${e.message})`)
        }
        t.save_ms = Date.now() - s0
      } else {
        waitUntil(saving.catch(() => {}))
      }
    }

    if (fx && !fxMp3) {
      const f0 = Date.now()
      mp3 = await applyFx(mp3, fx)
      t.fx_ms = Date.now() - f0
      if (key) {
        finalKey = fxKey(key, fx)
        const savingFx = saveAudio(finalKey, mp3, { t: meta.phrase, l: language, s: speed, b: voice.id, x: JSON.stringify(fx) })
        if (flag(p.json)) {
          const s1 = Date.now()
          try {
            sizes = await savingFx
          } catch (e) {
            throw new ApiError(502, 'storage_failed', `Could not store the audio in Firebase (${e.message})`)
          }
          t.save_ms = Date.now() - s1
        } else waitUntil(savingFx.catch(() => {}))
      }
    } else if (fxMp3) finalKey = fxKey(key, fx)
    const outKey = finalKey || key
    const tm = meta.timing
    const siteQueue = tm ? secs(tm.created_at, tm.started_at) : null
    const siteProcess = tm ? secs(tm.started_at, tm.completed_at) : null
    const total = Date.now() - started
    const st = [['total', total], ['cache', t.cache_ms], ['queue', t.queue_ms], ['synth', t.synth_ms], ['download', t.download_ms], ['fx', t.fx_ms], ['save', t.save_ms]]
    res.setHeader('Server-Timing', st.filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k};dur=${v}`).join(', '))
    res.setHeader('X-Verity-Via', via)
    if (outKey) res.setHeader('X-Verity-Id', outKey)
    res.setHeader('X-Verity-Voice', String(voice.id))
    if (!flag(p.json)) {
      res.setHeader('Content-Type', 'audio/mpeg')
      res.setHeader('Content-Disposition', `attachment; filename="${voice.name}.mp3"`)
      res.setHeader('Cache-Control', 'no-store')
      if (siteQueue !== null) res.setHeader('X-Verity-Site-Queue-S', String(siteQueue))
      if (siteProcess !== null) res.setHeader('X-Verity-Site-Process-S', String(siteProcess))
      return res.status(200).send(mp3)
    }
    return res.status(200).json({
      ok: true,
      id: outKey,
      url: `${base}/f?id=${outKey}`,
      voice: { id: voice.id, name: voice.name, url: voice.url },
      fx: fx || undefined,
      original_id: finalKey ? key : undefined,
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
      raw_bytes: mp3.length,
      stored_bytes: sizes ? sizes.stored : null,
      site_queue_s: siteQueue,
      site_process_s: siteProcess,
      stages: t,
      took_ms: Date.now() - started
    })
  } catch (e) {
    const status = e.status || 500
    if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter))
    return res.status(status).json({ ok: false, error: e.code || 'internal_error', message: e.message, retry_after: e.retryAfter || undefined })
  }
}
