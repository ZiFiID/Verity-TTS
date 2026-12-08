import { Agent, ProxyAgent, fetch as ufetch } from 'undici'
import { waitUntil } from '@vercel/functions'
import { BOARD_ID, BOARD_URL, UA } from './config.js'
import { ApiError } from './text.js'
import { loadSession, loadWarm, saveWarm } from './session.js'
import { activeProxy } from './proxy.js'

const ORIGIN = 'https://www.101soundboards.com'
const BACKUP_AFTER_MS = 12000
const fast = globalThis.__verityFast || (globalThis.__verityFast = { jar: null, agent: null, agentId: null, base: 0, loadedAt: 0, blockedUntil: 0, persisted: null, init: null, seed: null })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CONNECT_ERRORS = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/

class Fallback extends Error {}

function ua() {
  return process.env.VERITY_UA || UA
}

function cookieHeader() {
  return [...fast.jar].map(([k, v]) => `${k}=${v}`).join('; ')
}

function absorb(res) {
  const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  for (const line of lines) {
    const pair = line.split(';')[0]
    const i = pair.indexOf('=')
    if (i < 1 || !fast.jar) continue
    const name = pair.slice(0, i).trim()
    const value = pair.slice(i + 1).trim()
    if (!value || /expires=Thu, 01[ -]Jan[ -]1970/i.test(line)) fast.jar.delete(name)
    else fast.jar.set(name, value)
  }
}

function makeAgent(proxy) {
  const keep = { keepAliveTimeout: 60000, keepAliveMaxTimeout: 600000 }
  return proxy
    ? new ProxyAgent({ uri: `http://${proxy.host}:${proxy.port}`, token: `Basic ${Buffer.from(`${proxy.user}:${proxy.pass}`).toString('base64')}`, ...keep })
    : new Agent(keep)
}

async function loadJar() {
  const [proxy, saved, warmed] = await Promise.all([activeProxy(), loadSession(), loadWarm()])
  const id = proxy ? proxy.id : null
  if (!saved || (saved.proxy || null) !== id) return false
  const base = saved.savedAt || 0
  if (fast.jar && fast.base === base && fast.agentId === id) {
    fast.loadedAt = Date.now()
    return true
  }
  const jar = new Map()
  for (const c of saved.cookies || []) if (c && c.name && c.value) jar.set(c.name, c.value)
  if (!jar.has('cf_clearance')) return false
  if (warmed && warmed.base === base && (warmed.proxy || null) === id) {
    for (const [name, value] of warmed.jar || []) if (name !== 'cf_clearance') jar.set(name, value)
  }
  if (!fast.agent || fast.agentId !== id) {
    if (fast.agent) fast.agent.close().catch(() => {})
    fast.agent = makeAgent(proxy)
    fast.agentId = id
  }
  fast.jar = jar
  fast.base = base
  fast.loadedAt = Date.now()
  return true
}

function fastInit() {
  if (fast.jar && Date.now() - fast.loadedAt < 600000) return Promise.resolve(true)
  if (!fast.init) {
    fast.init = loadJar().finally(() => {
      fast.init = null
    })
  }
  return fast.init
}

function headersFor(binary, hasBody) {
  const h = {
    'User-Agent': ua(),
    Accept: binary ? '*/*' : 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: BOARD_URL,
    Origin: ORIGIN,
    'X-Requested-With': 'XMLHttpRequest',
    'sec-ch-ua': '"Microsoft Edge";v="138", "Chromium";v="138", "Not)A;Brand";v="8"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    Cookie: cookieHeader()
  }
  const x = fast.jar.get('XSRF-TOKEN')
  if (x) h['X-XSRF-TOKEN'] = decodeURIComponent(x)
  if (hasBody) h['Content-Type'] = 'application/json'
  return h
}

function blocked(res) {
  return res.status === 403 || Boolean(res.headers.get('cf-mitigated'))
}

function lockFast(ms, why) {
  fast.blockedUntil = Date.now() + ms
  fast.jar = null
  throw new Fallback(why)
}

async function ping(url) {
  const res = await ufetch(url, {
    method: 'GET',
    headers: headersFor(false, false),
    dispatcher: fast.agent || undefined,
    signal: AbortSignal.timeout(8000),
    redirect: 'manual'
  })
  absorb(res)
  const bad = blocked(res)
  await res.arrayBuffer().catch(() => {})
  return !bad
}

function remember() {
  if (!fast.jar) return
  waitUntil(saveWarm({ base: fast.base, proxy: fast.agentId, jar: [...fast.jar] }))
}

async function seedOnce() {
  for (const url of [`${ORIGIN}/api/v1/tts/stats`, BOARD_URL]) {
    if (!(await ping(url))) lockFast(45000, 'cloudflare_403_seed')
    if (fast.jar && fast.jar.has('XSRF-TOKEN')) return remember()
  }
  lockFast(30000, 'no_xsrf_cookie')
}

function fastSeed() {
  if (!fast.seed) {
    fast.seed = seedOnce().finally(() => {
      fast.seed = null
    })
  }
  return fast.seed
}

export function prime() {
  fastInit().catch(() => {})
}

export async function warmup() {
  if (Date.now() < fast.blockedUntil || !(await fastInit())) return false
  if (!fast.jar.has('XSRF-TOKEN')) await fastSeed()
  const ok = await ping(`${ORIGIN}/api/v1/tts/stats`)
  if (ok) remember()
  return ok
}

async function fastCall(method, path, body, binary) {
  if (Date.now() < fast.blockedUntil) throw new Fallback('fast_paused')
  if (!(await fastInit())) lockFast(30000, 'no_saved_session')
  const url = path.startsWith('http') ? path : ORIGIN + path
  for (let round = 0; round < 2; round++) {
    if (!fast.jar) throw new Fallback('fast_reset')
    if (method !== 'GET' && !fast.jar.has('XSRF-TOKEN')) await fastSeed()
    const res = await ufetch(url, {
      method,
      headers: headersFor(binary, body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      dispatcher: fast.agent || undefined,
      signal: AbortSignal.timeout(binary ? 25000 : 15000),
      redirect: 'manual'
    })
    absorb(res)
    if (res.status === 419 && round === 0) {
      await res.arrayBuffer().catch(() => {})
      if (fast.jar) fast.jar.delete('XSRF-TOKEN')
      continue
    }
    if (blocked(res)) {
      await res.arrayBuffer().catch(() => {})
      lockFast(45000, 'cloudflare_403')
    }
    if (binary) {
      const buf = Buffer.from(await res.arrayBuffer())
      return { status: res.status, ok: res.ok, buf, text: '', json: null, via: 'fast' }
    }
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {}
    return { status: res.status, ok: res.ok, json, text: text.slice(0, 300), buf: null, via: 'fast' }
  }
  throw new Fallback('xsrf_mismatch')
}

const inPage = async (method, path, body, binary) => {
  const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '')
  const init = { method, headers: { Accept: binary ? '*/*' : 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'X-XSRF-TOKEN': xsrf }, signal: AbortSignal.timeout(20000) }
  if (body) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const r = await fetch(path, init)
  if (binary) {
    const bytes = new Uint8Array(await r.arrayBuffer())
    let bin = ''
    for (let o = 0; o < bytes.length; o += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(o, o + 8192))
    return { status: r.status, b64: btoa(bin) }
  }
  return { status: r.status, text: await r.text() }
}

async function browserCall(method, path, body, binary) {
  const { getPage, resetPage, persist } = await import('./browser.js')
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt++) {
    let page
    try {
      page = await getPage()
    } catch (e) {
      lastError = e
      if (attempt === 0) {
        await resetPage()
        continue
      }
      throw e
    }
    if (fast.persisted !== page) {
      fast.persisted = page
      await persist(page).catch(() => {})
      fast.jar = null
      fast.blockedUntil = 0
    }
    let r
    try {
      r = await Promise.race([page.evaluate(inPage, method, path, body === undefined ? null : body, Boolean(binary)), sleep(30000).then(() => ({ timeout: true }))])
    } catch (e) {
      r = { error: String(e && e.message ? e.message : e).slice(0, 160) }
    }
    if (r.timeout || r.error) {
      lastError = new Error(r.timeout ? 'page_call_timeout' : r.error)
      await resetPage()
      continue
    }
    if ((r.status === 419 || r.status === 403) && attempt === 0) {
      lastError = new Error(`status_${r.status}`)
      await resetPage()
      continue
    }
    if (binary) return { status: r.status, ok: r.status >= 200 && r.status < 300, buf: Buffer.from(r.b64 || '', 'base64'), text: '', json: null, via: 'browser' }
    let json = null
    try {
      json = JSON.parse(r.text)
    } catch {}
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json, text: String(r.text || '').slice(0, 300), buf: null, via: 'browser' }
  }
  throw new ApiError(504, 'browser_failed', `The server browser could not complete the request (${lastError ? lastError.message : 'unknown'})`)
}

async function call(ctx, method, path, body, binary) {
  const note = (msg) => {
    if (!ctx.notes.includes(msg)) ctx.notes.push(msg)
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fastCall(method, path, body, binary)
      if (method === 'GET' && (r.status === 429 || r.status >= 500) && attempt < 2) {
        note(`fast_status_${r.status}`)
        await sleep(400 * (attempt + 1))
        continue
      }
      ctx.fastOk++
      return r
    } catch (e) {
      if (e instanceof Fallback) {
        note(e.message)
        break
      }
      const code = String((e && (e.cause && e.cause.code ? e.cause.code : e.message)) || e).slice(0, 60)
      note(`fast_error:${code}`)
      if (attempt < 2 && (method === 'GET' || CONNECT_ERRORS.test(code))) {
        await sleep(300 * (attempt + 1))
        continue
      }
      break
    }
  }
  try {
    const r = await browserCall(method, path, body, binary)
    ctx.browserOk++
    return r
  } catch (e) {
    const detail = e && e.message ? e.message : String(e)
    throw new ApiError((e && e.status) || 504, (e && e.code) || 'browser_failed', `${detail} [fast notes: ${ctx.notes.join(',') || 'none'}]`)
  }
}

function summary(ctx) {
  return ` [fast ok: ${ctx.fastOk}, browser ok: ${ctx.browserOk}, notes: ${ctx.notes.join(',') || 'none'}]`
}

export async function runTts({ text, language, speed, job, waitMs, hedge = 1 }) {
  const t0 = Date.now()
  const deadline = t0 + Math.min(waitMs, 250000)
  const ctx = { fastOk: 0, browserOk: 0, notes: [] }
  let ids = job ? String(job).split(',').map((n) => Number(n)).filter(Boolean) : []
  let phraseId = ids[0] || 0
  let requeues = 0
  let backups = job ? 0 : Math.min(Math.max(Number(hedge) || 1, 1), 3) - 1
  let backupAt = 0
  const late = []

  const queueOne = async (tries = 4) => {
    let last = ''
    for (let attempt = 1; attempt <= tries; attempt++) {
      const r = await call(ctx, 'POST', `/api/v1/boards/${BOARD_ID}/tts_phrase`, { phrase_text: text, language, speed })
      const id = r.json && r.json.data && r.json.data.tts_phrase_id
      if (r.ok && id) return Number(id)
      last = `${r.status} ${r.text}`
      ctx.notes.push(`queue_status_${r.status}`)
      if (r.status === 429 && /limit/i.test(r.text)) {
        throw new ApiError(429, 'rate_limited', (r.json && r.json.message) || 'The voice site rate limit was reached')
      }
      if (attempt === tries) break
      if (r.status === 429 || r.status >= 500) {
        await sleep(600 * attempt)
        continue
      }
      if (r.status === 419 || r.status === 403 || r.status === 401) {
        fast.jar = null
        fast.loadedAt = 0
        await sleep(300)
        continue
      }
      break
    }
    throw new ApiError(502, 'queue_failed', `Could not queue the phrase (${last})${summary(ctx)}`)
  }

  const finish = async (d, polls) => {
    for (let i = 0; i < 3; i++) {
      const a = await call(ctx, 'GET', d.sound.sound_file_url, undefined, true)
      if (a.ok && a.buf && a.buf.length > 800) {
        return {
          pending: false,
          mp3: a.buf,
          phraseId,
          soundId: d.sound.id,
          durationMs: d.sound.sound_duration,
          transcript: d.sound.sound_transcript,
          phrase: d.phrase_text,
          polls,
          hedged: ids.length,
          timing: { created_at: d.created_at, started_at: d.started_at, completed_at: d.completed_at },
          via: ctx.browserOk && ctx.fastOk ? 'mixed' : ctx.browserOk ? 'browser' : 'fast',
          notes: ctx.notes
        }
      }
      await sleep(300)
    }
    throw new ApiError(502, 'audio_fetch_failed', `The audio file could not be downloaded${summary(ctx)}`)
  }

  if (!ids.length) {
    ids = [await queueOne()]
    phraseId = ids[0]
    backupAt = Date.now() + BACKUP_AFTER_MS
  }

  let polls = 0
  let info = null
  let badRounds = 0
  for (;;) {
    if (polls > 0 && Date.now() >= deadline) return { pending: true, phraseId: ids.join(','), info, polls, notes: ctx.notes }
    await sleep(polls < 12 ? 300 : polls < 26 ? 700 : 1200)
    if (backups > 0 && Date.now() >= backupAt) {
      backups--
      backupAt = Date.now() + BACKUP_AFTER_MS
      queueOne(1).then((id) => late.push(id)).catch(() => {})
    }
    ids.push(...late.splice(0))
    const rs = await Promise.all(ids.map((id) => call(ctx, 'GET', `/api/v1/tts/phrases/${id}`).then((r) => ({ id, r })).catch((err) => ({ id, err }))))
    polls++
    const keep = []
    let winner = null
    let anyData = false
    let notFound = 0
    for (const { id, r, err } of rs) {
      if (err || !r) {
        keep.push(id)
        continue
      }
      if (r.status === 404) {
        notFound++
        continue
      }
      const d = r.ok && r.json && r.json.data
      if (!d) {
        keep.push(id)
        continue
      }
      anyData = true
      if (d.failed_at) continue
      if (d.completed_at && d.sound && !winner) {
        winner = d
        phraseId = id
      }
      keep.push(id)
      if (!info || (d.started_at && !info.started_at)) info = { created_at: d.created_at, started_at: d.started_at, attempts: d.attempts_count }
    }
    if (winner) return finish(winner, polls)
    if (!anyData && keep.length) {
      if (++badRounds > 8) throw new ApiError(502, 'poll_failed', `Polling failed${summary(ctx)}`)
      await sleep(800)
    } else {
      badRounds = 0
    }
    ids = keep
    if (!ids.length) {
      if (notFound) throw new ApiError(404, 'job_not_found', `Phrase ${phraseId} was not found for this session`)
      if (!job && requeues < 2) {
        requeues++
        ids = [await queueOne()]
        phraseId = ids[0]
        polls = 0
        continue
      }
      throw new ApiError(502, 'tts_failed', `The site failed to synthesize the phrase${summary(ctx)}`)
    }
  }
}
