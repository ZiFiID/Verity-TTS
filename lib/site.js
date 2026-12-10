import { ProxyAgent, fetch as ufetch } from 'undici'
import { waitUntil } from '@vercel/functions'
import { BOARD_ID, BOARD_URL, SITE_ORIGIN, UA } from './config.js'
import { ApiError } from './text.js'
import { loadSessionFor, saveSessionFor, loadWarmFor, saveWarmFor } from './session.js'
import { pid, loadProxyConfig, findProxy, activeProxy, pickProxy, markLimited, markDead, markWarm, markChallenged, markFast, noteUse, isOpen, filterOpen, pruneBoard, DEAD_MS, DEAD_FREE_MS } from './proxy.js'

const ORIGIN = SITE_ORIGIN
const BACKUP_AFTER_MS = 12000
const MAX_DEAD_ROTATIONS = 6
const FREE_WARM = 24
const STAGGER_MS = 1000
const LANE_BUDGET_MS = 22000
const LANE_SLOW_MS = 5500
const SLOW_DEAD_MS = 600000
const MAX_LANES = 10
const FREE_JSON_MS = 4500
const FREE_BIN_MS = 9000
const FREE_PING_MS = 5000
const WARM_EVERY_MS = 180000
const deadFor = (p) => (p && p.seed ? DEAD_FREE_MS : DEAD_MS)
const lanes = globalThis.__verityLanes || (globalThis.__verityLanes = new Map())
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CONNECT_ERRORS = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EPIPE|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_PROXY|Proxy response|tunnel/i
const SLOW = /TimeoutError|timeout|aborted/i
const RETIRE = new Set(['proxy_failed', 'cloudflare_blocked', 'challenge_pending', 'browser_failed'])

class Fallback extends Error {}
class ProxyFault extends Error {}

const cancelled = () => new ApiError(499, 'cancelled', 'cancelled')
const timer = (ms, ac) => (ac ? AbortSignal.any([AbortSignal.timeout(ms), ac.signal]) : AbortSignal.timeout(ms))

function ua() {
  return process.env.VERITY_UA || UA
}

function makeAgent(proxy) {
  return new ProxyAgent({
    uri: `http://${proxy.host}:${proxy.port}`,
    ...(proxy.user ? { token: `Basic ${Buffer.from(`${proxy.user}:${proxy.pass}`).toString('base64')}` } : {}),
    keepAliveTimeout: 60000,
    keepAliveMaxTimeout: 600000
  })
}

function lane(proxy) {
  const k = pid(proxy.id)
  const sig = `${proxy.user}:${proxy.pass}`
  let L = lanes.get(k)
  if (!L) {
    L = { k, proxy, sig: null, agent: null, jar: null, base: 0, loadedAt: 0, blockedUntil: 0, init: null, seed: null, persisted: null }
    lanes.set(k, L)
  }
  L.proxy = proxy
  if (L.sig !== sig) {
    if (L.agent) L.agent.close().catch(() => {})
    L.agent = makeAgent(proxy)
    L.sig = sig
  }
  return L
}

function cookieHeader(L) {
  return [...L.jar].map(([k, v]) => `${k}=${v}`).join('; ')
}

function absorb(L, res) {
  const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  for (const line of lines) {
    const pair = line.split(';')[0]
    const i = pair.indexOf('=')
    if (i < 1 || !L.jar) continue
    const name = pair.slice(0, i).trim()
    const value = pair.slice(i + 1).trim()
    if (!value || /expires=Thu, 01[ -]Jan[ -]1970/i.test(line)) L.jar.delete(name)
    else L.jar.set(name, value)
  }
}

async function loadJar(L) {
  const [saved, warmed] = await Promise.all([loadSessionFor(L.proxy), loadWarmFor(L.proxy)])
  if (!saved) {
    if (!L.jar) {
      L.jar = new Map()
      L.base = 0
    }
    L.loadedAt = Date.now()
    return true
  }
  const base = saved.savedAt || 0
  if (L.jar && L.base === base) {
    L.loadedAt = Date.now()
    return true
  }
  const jar = new Map()
  for (const c of saved.cookies || []) if (c && c.name && c.value) jar.set(c.name, c.value)
  if (!jar.size) return false
  if (warmed && warmed.base === base) {
    for (const [name, value] of warmed.jar || []) if (name !== 'cf_clearance') jar.set(name, value)
  }
  L.jar = jar
  L.base = base
  L.loadedAt = Date.now()
  waitUntil(markWarm(L.proxy))
  return true
}

function fastInit(L) {
  if (L.jar && Date.now() - L.loadedAt < 600000) return Promise.resolve(true)
  if (!L.init) {
    L.init = loadJar(L).finally(() => {
      L.init = null
    })
  }
  return L.init
}

function headersFor(L, binary, hasBody) {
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
    Cookie: cookieHeader(L)
  }
  const x = L.jar.get('XSRF-TOKEN')
  if (x) h['X-XSRF-TOKEN'] = decodeURIComponent(x)
  if (hasBody) h['Content-Type'] = 'application/json'
  return h
}

function blocked(res) {
  return res.status === 403 || Boolean(res.headers.get('cf-mitigated'))
}

function lockFast(L, ms, why) {
  if (/403/.test(why) && (!L.jar || !L.jar.has('cf_clearance'))) waitUntil(markChallenged(L.proxy))
  L.blockedUntil = Date.now() + ms
  L.jar = null
  throw new Fallback(why)
}

async function ping(L, url) {
  const res = await ufetch(url, {
    method: 'GET',
    headers: headersFor(L, false, false),
    dispatcher: L.agent,
    signal: AbortSignal.timeout(L.proxy.seed ? FREE_PING_MS : 8000),
    redirect: 'manual'
  })
  if (res.status === 407) {
    await res.arrayBuffer().catch(() => {})
    throw new ProxyFault('proxy_auth_407')
  }
  absorb(L, res)
  const bad = blocked(res)
  await res.arrayBuffer().catch(() => {})
  return !bad
}

function remember(L) {
  if (!L.jar) return
  waitUntil(saveWarmFor(L.proxy, { base: L.base, proxy: L.proxy.id, jar: [...L.jar] }))
}

function saveCold(L) {
  if (!L.jar || L.jar.has('cf_clearance') || L.base) return
  const base = Date.now()
  L.base = base
  const cookies = [...L.jar].map(([name, value]) => ({ name, value }))
  waitUntil(saveSessionFor(L.proxy, { savedAt: base, proxy: L.proxy.id, cookies }).then(() => markWarm(L.proxy)))
}

async function seedOnce(L) {
  for (const url of [`${ORIGIN}/api/v1/tts/stats`, BOARD_URL]) {
    if (!(await ping(L, url))) lockFast(L, 45000, 'cloudflare_403_seed')
    if (L.jar && L.jar.has('XSRF-TOKEN')) {
      saveCold(L)
      return remember(L)
    }
  }
  lockFast(L, 30000, 'no_xsrf_cookie')
}

function fastSeed(L) {
  if (!L.seed) {
    L.seed = seedOnce(L).finally(() => {
      L.seed = null
    })
  }
  return L.seed
}

export function prime() {
  pickProxy()
    .then((pick) => (pick.proxy && !pick.proxy.seed ? fastInit(lane(pick.proxy)) : null))
    .catch(() => {})
  if (Date.now() - (globalThis.__verityWarmAt || 0) > WARM_EVERY_MS) {
    globalThis.__verityWarmAt = Date.now()
    waitUntil(warmup(0).catch(() => {}))
  }
}

export async function warmup(boot = 1) {
  const config = await loadProxyConfig()
  const out = { total: config.list.length, warm: 0, cold: 0, booted: 0 }
  const cold = []
  const queue = config.list.filter((p) => !p.seed)
  const free = await filterOpen(config.list.filter((p) => p.seed)).catch(() => config.list.filter((p) => p.seed))
  for (let i = 0; i < FREE_WARM && free.length; i++) queue.push(free.splice(Math.floor(Math.random() * free.length), 1)[0])
  waitUntil(pruneBoard().catch(() => {}))
  const worker = async () => {
    while (queue.length) {
      const p = queue.shift()
      const L = lane(p)
      try {
        if (Date.now() < L.blockedUntil) {
          cold.push(p)
          continue
        }
        const t = Date.now()
        await fastInit(L)
        if (!L.jar.has('XSRF-TOKEN')) await fastSeed(L)
        if (await ping(L, `${ORIGIN}/api/v1/tts/stats`)) {
          remember(L)
          if (p.seed) waitUntil(markFast(p, Date.now() - t))
          out.warm++
        } else {
          cold.push(p)
        }
      } catch (e) {
        const code = String((e && ((e.cause && e.cause.code) || e.code || e.message)) || e)
        if (e instanceof Fallback) cold.push(p)
        else if (e instanceof ProxyFault || CONNECT_ERRORS.test(code)) waitUntil(markDead(p, deadFor(p)))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, queue.length) }, worker))
  out.cold = cold.length
  let launched = false
  for (const p of cold) {
    if (out.booted >= boot) break
    if (p.seed) continue
    if (!(await isOpen(p))) continue
    try {
      const { getPage } = await import('./browser.js')
      launched = true
      await getPage(p)
      const L = lane(p)
      L.jar = null
      L.blockedUntil = 0
      out.booted++
    } catch {
      waitUntil(markDead(p, deadFor(p)))
    }
  }
  if (launched) {
    const { resetPage } = await import('./browser.js')
    await resetPage()
  }
  return out
}

async function fastCall(L, method, path, body, binary, ac) {
  if (Date.now() < L.blockedUntil) throw new Fallback('fast_paused')
  if (!(await fastInit(L))) lockFast(L, 30000, 'no_saved_session')
  const url = path.startsWith('http') ? path : ORIGIN + path
  for (let round = 0; round < 2; round++) {
    if (!L.jar) throw new Fallback('fast_reset')
    if (method !== 'GET' && !L.jar.has('XSRF-TOKEN')) await fastSeed(L)
    const res = await ufetch(url, {
      method,
      headers: headersFor(L, binary, body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      dispatcher: L.agent,
      signal: timer(L.proxy.seed ? (binary ? FREE_BIN_MS : FREE_JSON_MS) : binary ? 25000 : 15000, ac),
      redirect: 'manual'
    })
    if (res.status === 407) {
      await res.arrayBuffer().catch(() => {})
      throw new ProxyFault('proxy_auth_407')
    }
    absorb(L, res)
    if (res.status === 419 && round === 0) {
      await res.arrayBuffer().catch(() => {})
      if (L.jar) L.jar.delete('XSRF-TOKEN')
      continue
    }
    if (blocked(res)) {
      await res.arrayBuffer().catch(() => {})
      lockFast(L, 45000, 'cloudflare_403')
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

async function browserCall(ctx, method, path, body, binary) {
  const L = lane(ctx.proxy)
  const { getPage, resetPage, persist } = await import('./browser.js')
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt++) {
    let page
    try {
      page = await getPage(ctx.proxy)
    } catch (e) {
      lastError = e
      if (attempt === 0 && !(e && e.code === 'cloudflare_blocked')) {
        await resetPage()
        continue
      }
      throw e
    }
    if (L.persisted !== page) {
      L.persisted = page
      await persist(page).catch(() => {})
      L.jar = null
      L.blockedUntil = 0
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

async function call(ctx, method, path, body, binary, strict) {
  const L = lane(ctx.proxy)
  const note = (msg) => {
    if (!ctx.notes.includes(msg)) ctx.notes.push(msg)
  }
  let netFail = ''
  const tries = ctx.racing && ctx.proxy && ctx.proxy.seed ? 1 : 3
  for (let attempt = 0; attempt < tries; attempt++) {
    if (ctx.cancelled) throw cancelled()
    try {
      const r = await fastCall(L, method, path, body, binary, ctx.ac)
      if (method === 'GET' && (r.status === 429 || r.status >= 500) && attempt < tries - 1) {
        note(`fast_status_${r.status}`)
        await sleep(300 * (attempt + 1))
        continue
      }
      ctx.fastOk++
      return r
    } catch (e) {
      if (ctx.cancelled) throw cancelled()
      if (e instanceof ProxyFault) throw new ApiError(502, 'proxy_failed', e.message)
      if (e instanceof Fallback) {
        note(e.message)
        break
      }
      const code = String((e && ((e.cause && e.cause.code) || e.code || e.message)) || e).slice(0, 80)
      note(`fast_error:${code}`)
      const net = CONNECT_ERRORS.test(code)
      const slow = SLOW.test(code)
      if (net || slow) netFail = code
      if (attempt < tries - 1 && (net || (slow && method === 'GET'))) {
        await sleep(200 * (attempt + 1))
        continue
      }
      break
    }
  }
  if (netFail && strict) throw new ApiError(502, 'proxy_failed', `Proxy network error (${netFail})`)
  if (ctx.proxy && ctx.proxy.seed) throw new ApiError(502, 'proxy_failed', `Free proxy failed (${netFail || ctx.notes.join(',') || 'blocked'})`)
  try {
    const r = await browserCall(ctx, method, path, body, binary)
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

function cooldown(r) {
  const text = String(r.text || '')
  const m = text.match(/(\d+)\s*(second|sec|minute|min)/i)
  if (m) {
    const n = Number(m[1])
    const ms = /^s/i.test(m[2]) ? n * 1000 : n * 60000
    return Math.min(Math.max(ms + 5000, 15000), 900000)
  }
  return /limit|phrase|too many/i.test(text) ? 600000 : 90000
}

function exhausted(pick) {
  if (!pick.total) return new ApiError(503, 'no_proxy', 'No proxy is available right now')
  const secs = pick.until ? Math.max(1, Math.ceil((pick.until - Date.now()) / 1000)) : 60
  const e = new ApiError(429, 'rate_limited', `Rate limited: every proxy is at its limit, retry in about ${secs}s`)
  e.retryAfter = secs
  return e
}

export async function runTts(opts) {
  const ctx = { fastOk: 0, browserOk: 0, notes: [], proxy: null, tried: [...(opts.avoid || [])] }
  try {
    return await execute(ctx, opts)
  } catch (e) {
    if (e && typeof e === 'object') e.tried = ctx.tried
    throw e
  }
}

function lanectx(main) {
  return { fastOk: 0, browserOk: 0, notes: [], proxy: null, tried: main.tried, racing: true, cancelled: false, ac: new AbortController() }
}

async function direct(url) {
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const res = await ufetch(url, { method: 'GET', headers: { 'User-Agent': ua(), Accept: '*/*', Referer: BOARD_URL }, signal: AbortSignal.timeout(6000), redirect: 'follow' })
    if (!res.ok) {
      await res.arrayBuffer().catch(() => {})
      return null
    }
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.length > 800 && !/text\/html/i.test(res.headers.get('content-type') || '') ? buf : null
  } catch {
    return null
  }
}

async function execute(ctx, { text, language, speed, job, waitMs, hedge = 1, px, race = 3 }) {
  const t0 = Date.now()
  const deadline = t0 + Math.min(waitMs, 250000)
  let ids = job ? String(job).split(',').map((n) => Number(n)).filter(Boolean) : []
  let phraseId = ids[0] || 0
  let requeues = 0
  let backups = job ? 0 : Math.min(Math.max(Number(hedge) || 1, 1), 3) - 1
  let backupAt = 0
  const late = []
  const stage = { queue_ms: null, synth_ms: null, download_ms: null, lanes: 0 }
  const racers = Math.min(Math.max(Math.floor(Number(race)) || 1, 1), 5)

  if (job) {
    ctx.proxy = px ? await findProxy(px) : await activeProxy()
    if (!ctx.proxy) throw new ApiError(404, 'job_not_found', 'The proxy that owns this phrase is no longer available')
  }

  const claim = async (lc) => {
    for (let i = 0; i < 4; i++) {
      if (lc.cancelled) throw cancelled()
      const pick = await pickProxy({ exclude: ctx.tried })
      if (!pick.proxy) throw exhausted(pick)
      const k = pid(pick.proxy.id)
      if (ctx.tried.includes(k)) continue
      if (lc.cancelled) throw cancelled()
      lc.proxy = pick.proxy
      ctx.tried.push(k)
      return
    }
    throw new ApiError(503, 'no_proxy', 'No free proxy slot is available right now')
  }

  const queueOne = async (lc, rotate = true) => {
    let last = ''
    let soft = 0
    let dead = 0
    const begun = Date.now()
    for (let round = 0; round < 12; round++) {
      if (lc.cancelled) throw cancelled()
      if (lc.racing && round > 0 && Date.now() - begun > LANE_BUDGET_MS) break
      if (!lc.proxy) await claim(lc)
      const proxy = lc.proxy
      let r
      try {
        r = await call(lc, 'POST', `/api/v1/boards/${BOARD_ID}/tts_phrase`, { phrase_text: text, language, speed }, false, true)
      } catch (e) {
        if (lc.cancelled) throw cancelled()
        if (!e || !RETIRE.has(e.code)) throw e
        last = e.code
        waitUntil(markDead(proxy, deadFor(proxy)))
        lc.notes.push(`proxy_dead:${pid(proxy.id)}:${e.code}`)
        if (!rotate || ++dead >= MAX_DEAD_ROTATIONS) throw e
        lc.proxy = null
        continue
      }
      const id = r.json && r.json.data && r.json.data.tts_phrase_id
      if (r.ok && id) {
        noteUse(proxy)
        waitUntil(markFast(proxy, Date.now() - begun))
        return Number(id)
      }
      last = `${r.status} ${r.text}`
      lc.notes.push(`queue_status_${r.status}`)
      if (r.status === 429) {
        waitUntil(markLimited(proxy, cooldown(r)))
        lc.notes.push(`limited:${pid(proxy.id)}`)
        if (!rotate) throw new ApiError(429, 'rate_limited', (r.json && r.json.message) || 'The voice site rate limit was reached')
        lc.proxy = null
        continue
      }
      if (r.status >= 500) {
        if (++soft > 2) break
        await sleep(400 * soft)
        continue
      }
      if (r.status === 419 || r.status === 403 || r.status === 401) {
        const L = lane(proxy)
        L.jar = null
        L.loadedAt = 0
        if (++soft > 2) {
          waitUntil(markDead(proxy, deadFor(proxy)))
          if (!rotate) break
          lc.proxy = null
        }
        await sleep(150)
        continue
      }
      break
    }
    throw new ApiError(502, 'queue_failed', `Could not queue the phrase (${last})${summary(lc)}`)
  }

  const definitive = (e) => e && e.code === 'queue_failed' && /queue the phrase \((404|400|422)/.test(String(e.message))
  const drained = (e) => e && (e.code === 'rate_limited' || e.code === 'no_proxy')

  let lanesLaunched = 0
  const raceQueue = () =>
    new Promise((resolve, reject) => {
      const lanes = []
      let live = 0
      let done = false
      let drainedNow = false
      let lastErr = null
      let tick = null
      const finishWith = (fn) => {
        done = true
        if (tick) clearInterval(tick)
        for (const o of lanes) clearTimeout(o.slowTimer)
        fn()
      }
      const cancelAll = (except) => {
        for (const o of lanes) {
          if (o !== except) {
            o.cancelled = true
            o.ac.abort()
          }
        }
      }
      const retire = (lc) => {
        if (lc.retired) return false
        lc.retired = true
        live--
        clearTimeout(lc.slowTimer)
        return true
      }
      const launch = () => {
        if (done || drainedNow || live >= racers || lanesLaunched >= MAX_LANES) return
        lanesLaunched++
        live++
        const lc = lanectx(ctx)
        lanes.push(lc)
        lc.slowTimer = setTimeout(() => {
          if (done || lc.retired) return
          lc.cancelled = true
          lc.ac.abort()
          if (lc.proxy && lc.proxy.seed) waitUntil(markDead(lc.proxy, SLOW_DEAD_MS))
          ctx.notes.push(`lane_slow:${lc.proxy ? pid(lc.proxy.id) : 'none'}`)
          retire(lc)
          launch()
          if (live === 0 && !done && lanesLaunched >= MAX_LANES) finishWith(() => reject(lastErr || new ApiError(504, 'queue_failed', `Could not queue the phrase (timeout)${summary(ctx)}`)))
        }, LANE_SLOW_MS)
        queueOne(lc, true).then(
          (id) => {
            retire(lc)
            if (done || lc.cancelled) return
            cancelAll(lc)
            ctx.proxy = lc.proxy
            ctx.fastOk += lc.fastOk
            ctx.browserOk += lc.browserOk
            for (const n of lc.notes) if (!ctx.notes.includes(n)) ctx.notes.push(n)
            finishWith(() => resolve(id))
          },
          (e) => {
            const was = retire(lc)
            if (done || lc.cancelled || !was) return
            if (!lastErr || !(e && e.code === 'cancelled')) lastErr = e
            for (const n of lc.notes) if (!ctx.notes.includes(n)) ctx.notes.push(n)
            if (definitive(e)) {
              cancelAll(null)
              return finishWith(() => reject(e))
            }
            if (drained(e)) drainedNow = true
            launch()
            if (live === 0) finishWith(() => reject(lastErr))
          }
        )
      }
      launch()
      if (racers > 1) launch()
      tick = setInterval(() => {
        if (done) return clearInterval(tick)
        launch()
      }, STAGGER_MS)
    }).finally(() => {
      stage.lanes = lanesLaunched
    })

  const finish = async (d, polls) => {
    const dl0 = Date.now()
    const url = d.sound.sound_file_url
    for (let i = 0; i < 3; i++) {
      const viaProxy = call(ctx, 'GET', url, undefined, true, false).then((a) => (a.ok && a.buf && a.buf.length > 800 ? a.buf : null), () => null)
      const viaDirect = i === 0 ? direct(url) : Promise.resolve(null)
      const buf = await new Promise((resolve) => {
        let n = 2
        const settle = (b) => {
          if (b) return resolve(b)
          if (--n === 0) resolve(null)
        }
        viaProxy.then(settle)
        viaDirect.then(settle)
      })
      if (buf) {
        stage.download_ms = Date.now() - dl0
        return {
          pending: false,
          mp3: buf,
          phraseId,
          proxy: pid(ctx.proxy.id),
          soundId: d.sound.id,
          durationMs: d.sound.sound_duration,
          transcript: d.sound.sound_transcript,
          phrase: d.phrase_text,
          polls,
          hedged: ids.length,
          timing: { created_at: d.created_at, started_at: d.started_at, completed_at: d.completed_at },
          stage,
          via: ctx.browserOk && ctx.fastOk ? 'mixed' : ctx.browserOk ? 'browser' : 'fast',
          notes: ctx.notes
        }
      }
      await sleep(200)
    }
    throw new ApiError(502, 'audio_fetch_failed', `The audio file could not be downloaded${summary(ctx)}`)
  }

  const enqueue = async () => {
    const q0 = Date.now()
    const id = racers > 1 ? await raceQueue() : await queueOne(ctx, true)
    stage.queue_ms = Date.now() - q0
    return id
  }

  if (!ids.length) {
    ids = [await enqueue()]
    phraseId = ids[0]
    backupAt = Date.now() + BACKUP_AFTER_MS
  }

  const synth0 = Date.now()
  let polls = 0
  let info = null
  let badRounds = 0
  for (;;) {
    if (polls > 0 && Date.now() >= deadline) return { pending: true, phraseId: ids.join(','), proxy: pid(ctx.proxy.id), info, polls, notes: ctx.notes, stage }
    await sleep(polls < 1 ? 150 : polls < 12 ? 280 : polls < 26 ? 700 : 1200)
    if (backups > 0 && Date.now() >= backupAt) {
      backups--
      backupAt = Date.now() + BACKUP_AFTER_MS
      queueOne(ctx, false).then((id) => late.push(id)).catch(() => {})
    }
    ids.push(...late.splice(0))
    const rs = await Promise.all(ids.map((id) => call(ctx, 'GET', `/api/v1/tts/phrases/${id}`, undefined, false, false).then((r) => ({ id, r })).catch((err) => ({ id, err }))))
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
    if (winner) {
      stage.synth_ms = Date.now() - synth0
      return finish(winner, polls)
    }
    if (!anyData && keep.length) {
      if (++badRounds > 8) throw new ApiError(502, 'poll_failed', `Polling failed${summary(ctx)}`)
      await sleep(500)
    } else {
      badRounds = 0
    }
    ids = keep
    if (!ids.length) {
      if (notFound) throw new ApiError(404, 'job_not_found', `Phrase ${phraseId} was not found for this session`)
      if (!job && requeues < 2) {
        requeues++
        ids = [await enqueue()]
        phraseId = ids[0]
        polls = 0
        continue
      }
      throw new ApiError(502, 'tts_failed', `The site failed to synthesize the phrase${summary(ctx)}`)
    }
  }
}
