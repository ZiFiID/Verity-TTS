import chromium from '@sparticuz/chromium'
import puppeteer from 'puppeteer-core'
import { BOARD_ID, BOARD_URL, UA } from './config.js'
import { ApiError } from './text.js'
import { loadSessionFor, saveSessionFor } from './session.js'
import { activeProxy, loadProxyConfig, markWarm } from './proxy.js'

const state = globalThis.__verity || (globalThis.__verity = {})
const KEEP = ['cf_clearance', 'tts_session', 'guest_session']
const FIRST_PARTY = /(^|\.)101soundboards\.com$/
const CLOUDFLARE = /(^|\.)cloudflare\.com$/
const HEAVY = ['image', 'font', 'media', 'stylesheet']
const THIRD_PARTY_BLOCKED = ['script', 'document', 'ping', 'other', 'websocket', 'image', 'font', 'media', 'stylesheet']
let chain = Promise.resolve()

function agent() {
  return process.env.VERITY_UA || UA
}

function envCookies() {
  const raw = process.env.VERITY_COOKIES
  if (!raw) return []
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list)
      ? list.filter((c) => c && c.name && c.value && c.domain).map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          secure: c.secure !== false,
          httpOnly: Boolean(c.httpOnly),
          sameSite: c.sameSite === 'no_restriction' ? 'None' : 'Lax'
        }))
      : []
  } catch {
    return []
  }
}

async function passChallenge(page) {
  const deadline = Date.now() + 20000
  let clicked = 0
  while (Date.now() < deadline) {
    const title = await page.title().catch(() => '')
    if (title && !/just a moment|attention required/i.test(title)) return true
    if (clicked < 4) {
      const frame = page.frames().find((f) => f.url().includes('challenges.cloudflare.com'))
      const handle = frame && (await frame.frameElement().catch(() => null))
      const box = handle && (await handle.boundingBox().catch(() => null))
      if (box) {
        await page.mouse.click(box.x + 28, box.y + box.height / 2).catch(() => {})
        clicked++
      }
    }
    await new Promise((r) => setTimeout(r, 1200))
  }
  return false
}

async function leanMode(page) {
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    if (req.isInterceptResolutionHandled()) return
    const type = req.resourceType()
    let host = ''
    try {
      host = new URL(req.url()).hostname
    } catch {}
    if (CLOUDFLARE.test(host)) return req.continue()
    if (FIRST_PARTY.test(host)) return HEAVY.includes(type) ? req.abort() : req.continue()
    return THIRD_PARTY_BLOCKED.includes(type) ? req.abort() : req.continue()
  })
}

function watchNet(page) {
  state.net = []
  const push = (row) => {
    state.net.push(row)
    if (state.net.length > 60) state.net.shift()
  }
  page.on('request', (req) => {
    const u = req.url()
    if (!u.includes('/api/') && !/ws|socket|pusher/i.test(u)) return
    const h = req.headers()
    push({
      t: new Date().toISOString().slice(11, 23),
      m: req.method(),
      u: u.replace('https://www.101soundboards.com', '').slice(0, 160),
      body: (req.postData() || '').slice(0, 500),
      hdr: Object.keys(h).filter((k) => !/^(sec-|user-agent|accept-language|accept-encoding|cookie|x-xsrf-token)/.test(k)).join(',')
    })
  })
  page.on('response', (res) => {
    const u = res.url()
    if (!u.includes('/api/')) return
    push({ t: new Date().toISOString().slice(11, 23), s: res.status(), u: u.replace('https://www.101soundboards.com', '').slice(0, 160) })
  })
}

export function netLog() {
  return state.net || []
}

async function start(lean, proxy) {
  const args = [
    ...chromium.args.filter((a) => !a.startsWith('--proxy')),
    '--disable-blink-features=AutomationControlled',
    '--window-size=1366,768',
    '--lang=en-US'
  ]
  if (proxy) args.push(`--proxy-server=http://${proxy.host}:${proxy.port}`)
  const browser = await puppeteer.launch({
    args,
    executablePath: await chromium.executablePath(),
    headless: 'shell',
    defaultViewport: { width: 1366, height: 768 }
  })
  const page = await browser.newPage()
  if (proxy && proxy.user) await page.authenticate({ username: proxy.user, password: proxy.pass })
  if (lean) await leanMode(page)
  watchNet(page)
  await page.setUserAgent(agent())
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' })
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false })
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] })
    window.chrome = window.chrome || { runtime: {} }
  })
  const proxyId = proxy ? proxy.id : null
  const saved = await loadSessionFor(proxy)
  const fromSaved = saved && (saved.proxy || null) === proxyId ? saved.cookies || [] : []
  const cookies = [...fromSaved, ...envCookies()]
  for (const cookie of cookies) await page.setCookie(cookie).catch(() => {})
  await page.goto(BOARD_URL, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {})
  return { browser, page, proxyId, loaded: cookies.length }
}

async function launch(proxy) {
  const { browser, page, proxyId, loaded } = await start(true, proxy)
  state.proxyId = proxyId
  state.proxy = proxy || null
  const ok = await passChallenge(page)
  if (!ok) {
    const title = await page.title().catch(() => '')
    await browser.close().catch(() => {})
    throw new ApiError(
      503,
      'cloudflare_blocked',
      `Cloudflare blocked the server browser session (title: "${title}", proxy: ${proxyId || 'direct'}, cookies loaded: ${loaded}), check the proxy or complete the challenge at /solve`
    )
  }
  await page.waitForFunction(() => /XSRF-TOKEN=/.test(document.cookie), { timeout: 5000 }).catch(() => {})
  await persist(page).catch(() => {})
  return { browser, page }
}

async function alive() {
  if (!state.page || !state.browser || !state.browser.connected) return false
  try {
    await state.page.evaluate('1')
    return true
  } catch {
    return false
  }
}

async function proxyChanged() {
  if (Date.now() - (state.proxyCheckedAt || 0) < 15000) return false
  state.proxyCheckedAt = Date.now()
  const config = await loadProxyConfig()
  const wanted = (config.list.find((p) => p.id === config.selected) || {}).id || null
  return wanted !== (state.proxyId || null)
}

export function currentProxyId() {
  return state.proxyId || null
}

export async function isCleared(page) {
  try {
    return await page.evaluate(
      () => !/just a moment|attention required/i.test(document.title) && /XSRF-TOKEN=/.test(document.cookie) && location.hostname === 'www.101soundboards.com'
    )
  } catch {
    return false
  }
}

export async function persist(page) {
  const all = await page.cookies('https://www.101soundboards.com').catch(() => [])
  const cookies = all
    .filter((c) => KEEP.includes(c.name))
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite || 'Lax',
      expires: c.expires > 0 ? c.expires : undefined
    }))
  if (!cookies.some((c) => c.name === 'cf_clearance')) return false
  const saved = await saveSessionFor(state.proxy || null, { savedAt: Date.now(), proxy: state.proxyId || null, cookies })
  if (saved && state.proxy) await markWarm(state.proxy)
  return saved
}

export async function resetPage() {
  if (state.browser) await state.browser.close().catch(() => {})
  state.browser = null
  state.page = null
  state.mode = null
  state.proxyCheckedAt = 0
}

async function open(proxy) {
  const target = proxy === undefined ? await activeProxy() : proxy
  const id = target ? target.id : null
  if ((await alive()) && (state.proxyId || null) === id) {
    if (await isCleared(state.page)) return state.page
    if (state.mode === 'solve') throw new ApiError(503, 'challenge_pending', 'Cloudflare challenge is pending, complete it at /solve')
  }
  await resetPage()
  const { browser, page } = await launch(target)
  state.browser = browser
  state.page = page
  state.mode = 'api'
  return page
}

export function getPage(proxy) {
  const run = chain.then(() => open(proxy))
  chain = run.catch(() => {})
  return run
}

export async function getSolvePage() {
  if ((await alive()) && !(await proxyChanged())) return state.page
  if (!state.opening) {
    state.opening = (async () => {
      await resetPage()
      const proxy = await activeProxy()
      const { browser, page, proxyId } = await start(false, proxy)
      state.browser = browser
      state.page = page
      state.mode = 'solve'
      state.proxyId = proxyId
      state.proxy = proxy || null
      return page
    })().finally(() => {
      state.opening = null
    })
  }
  return state.opening
}

export async function synthesize({ text, language, speed }) {
  const page = await getPage()
  const work = page.evaluate(
    async (boardId, body) => {
      window.__v = { stage: 'queue', polls: 0, last: null, t0: Date.now() }
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const timed = (url, options) => fetch(url, { ...(options || {}), signal: AbortSignal.timeout(15000) })
      const xsrf = () => decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '')
      const headers = () => ({
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-XSRF-TOKEN': xsrf()
      })
      try {
        const q = await timed(`/api/v1/boards/${boardId}/tts_phrase`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ phrase_text: body.text, language: body.language, speed: body.speed })
        })
        if (!q.ok) return { error: 'queue_failed', status: q.status, detail: (await q.text()).slice(0, 300) }
        const qj = await q.json()
        window.__v.queued = JSON.stringify(qj).slice(0, 500)
        const phraseId = qj.data.tts_phrase_id
        for (let i = 0; i < 45; i++) {
          window.__v.stage = 'poll'
          window.__v.polls = i
          await sleep(700)
          const p = await timed(`/api/v1/tts/phrases/${phraseId}`, { headers: headers() })
          window.__v.last = { status: p.status }
          if (!p.ok) continue
          const d = (await p.json()).data
          window.__v.last = { status: p.status, at: Date.now() - window.__v.t0, d: JSON.stringify({ ...d, sound: d.sound ? 'yes' : null }).slice(0, 700) }
          if (d.failed_at) return { error: 'tts_failed', phraseId }
          if (d.completed_at && d.sound) {
            window.__v.stage = 'audio'
            const a = await timed(d.sound.sound_file_url)
            window.__v.last = { audio: a.status, url: String(d.sound.sound_file_url).slice(0, 80) }
            if (!a.ok) return { error: 'audio_fetch_failed', status: a.status }
            const bytes = new Uint8Array(await a.arrayBuffer())
            let bin = ''
            for (let o = 0; o < bytes.length; o += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(o, o + 8192))
            return { b64: btoa(bin), phraseId, soundId: d.sound.id, durationMs: d.sound.sound_duration, transcript: d.sound.sound_transcript }
          }
        }
        return { error: 'timeout', phraseId }
      } catch (e) {
        return { error: 'js_error', stage: window.__v.stage, detail: String(e).slice(0, 200) }
      }
    },
    BOARD_ID,
    { text, language, speed }
  )
  let timer
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ expired: true }), 45000)
  })
  let result
  try {
    result = await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
  if (result.expired) {
    const info = await Promise.race([page.evaluate(() => window.__v).catch(() => null), new Promise((r) => setTimeout(() => r(null), 3000))])
    throw new ApiError(504, 'synth_timeout', `The server browser did not finish in time (progress: ${JSON.stringify(info)})`)
  }
  if (result.error) {
    if (result.status === 419 || result.status === 403) await resetPage()
    const status = result.error === 'queue_failed' && result.status >= 400 && result.status < 500 ? 502 : 504
    const detail = result.detail || `Failed: ${result.error}`
    throw new ApiError(status, result.error, result.stage ? `${detail} (stage: ${result.stage})` : detail)
  }
  return { ...result, mp3: Buffer.from(result.b64, 'base64') }
}
