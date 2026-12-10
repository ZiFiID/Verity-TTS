import { createHash } from 'node:crypto'
import { fbGet, fbPut } from './fb.js'
import { seal, unseal, canSeal } from './secure.js'

const PATH = 'verity/proxy'
const BOARD = 'verity/px'
const PIN = 'verity/pin'
const BOARD_TTL = 8000
const WINDOW_MS = 600000
const CHALLENGE_MS = 1800000
let memo = null
let board = { at: 0, map: {} }
let loading = null
const local = {}
const used = {}
const fastWrite = {}
const FAST_MS = 900000
const FAST_MAX_RTT = 7000

export const LIMIT_MS = 600000
export const DEAD_MS = 300000
export const DEAD_FREE_MS = 1800000

export function pid(id) {
  return createHash('sha1').update(String(id)).digest('hex').slice(0, 10)
}

const LIVE_FEEDS = [
  'https://router.dahono.com/api/proxy/free?protocol=https&format=txt&limit=1000',
  'https://router.dahono.com/api/proxy/free?protocol=http&format=txt&limit=1000'
]
const BACKUP_FEEDS = [
  'https://raw.githubusercontent.com/Dahono-com/free-proxy-list/main/proxies/https.txt',
  'https://raw.githubusercontent.com/Dahono-com/free-proxy-list/main/proxies/http.txt'
]
const FEED_TTL = 5000
const FEED_MAX_STALE = 30000
const FEED_TIMEOUT = 3500
const FEED_TRIES = 2
let seedMemo = { at: 0, got: 0, list: [], source: 'none' }
let seedLoading = null

async function fetchFeed(url) {
  for (let i = 0; i < FEED_TRIES; i++) {
    try {
      const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(FEED_TIMEOUT), headers: { Accept: 'text/plain' } })
      if (r.ok) return await r.text()
      if (r.status === 429) break
    } catch {}
  }
  return ''
}

function entry(line) {
  const m = String(line).trim().match(/^([a-z0-9.-]+):(\d{2,5})$/i)
  return m ? { id: `${m[1]}:${m[2]}`, host: m[1], port: Number(m[2]), user: '', pass: '', label: 'free', seed: true } : null
}

async function readFeeds(urls) {
  const texts = await Promise.all(urls.map(fetchFeed))
  const map = new Map()
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const p = entry(line)
      if (p) map.set(p.id, p)
    }
  }
  return [...map.values()]
}

async function pullSeed() {
  let source = 'live'
  let list = await readFeeds(LIVE_FEEDS)
  if (!list.length) {
    source = 'backup'
    list = await readFeeds(BACKUP_FEEDS)
  }
  const now = Date.now()
  seedMemo = list.length ? { at: now, got: now, list, source } : { ...seedMemo, at: now, source: 'stale' }
}

function refreshSeed() {
  if (process.env.VERITY_TEST_PROXIES) {
    const list = process.env.VERITY_TEST_PROXIES.split(',').map(entry).filter(Boolean)
    seedMemo = { at: Date.now(), got: Date.now(), list, source: 'test' }
    return Promise.resolve(list)
  }
  if (Date.now() - seedMemo.at < FEED_TTL) return Promise.resolve(seedMemo.list)
  if (!seedLoading) {
    seedLoading = pullSeed().finally(() => {
      seedLoading = null
    })
  }
  if (seedMemo.list.length && Date.now() - seedMemo.got < FEED_MAX_STALE) return Promise.resolve(seedMemo.list)
  return seedLoading.then(() => seedMemo.list)
}

function withSeed(list) {
  const have = new Set(list.map((p) => p.id))
  return list.concat(seedMemo.list.filter((p) => !have.has(p.id)))
}

async function loadOwn() {
  if (memo && Date.now() - memo.at < 20000) return memo.config
  if (!canSeal()) return { selected: null, list: [] }
  try {
    const row = await fbGet(PATH)
    const data = row && row.v ? unseal(row.v) : null
    const config = { selected: (data && data.selected) || null, list: data && Array.isArray(data.list) ? data.list.filter((p) => !p.seed) : [] }
    memo = { at: Date.now(), config }
    return config
  } catch {
    return memo ? memo.config : { selected: null, list: [] }
  }
}

export async function loadProxyConfig() {
  const [own] = await Promise.all([loadOwn(), refreshSeed()])
  return { selected: own.selected, list: withSeed(own.list) }
}

export async function saveProxyConfig(config) {
  if (!canSeal()) return false
  try {
    const own = config.list.filter((p) => !p.seed)
    await fbPut(PATH, { v: seal({ selected: config.selected || null, list: own }), at: Date.now() })
    memo = { at: Date.now(), config: { selected: config.selected || null, list: own } }
    return true
  } catch {
    return false
  }
}

export async function activeProxy() {
  const config = await loadProxyConfig()
  return config.list.find((p) => p.id === config.selected) || null
}

export async function findProxy(key) {
  if (!key) return null
  const config = await loadProxyConfig()
  const found = config.list.find((p) => pid(p.id) === key)
  if (found) return found
  const pinned = await fbGet(`${PIN}/${key}`).catch(() => null)
  const p = typeof pinned === 'string' ? entry(pinned) : null
  return p && pid(p.id) === key ? p : null
}

export function parseProxies(text) {
  const out = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    let entry = null
    const url = line.match(/^https?:\/\/([^:@\s]+):([^@\s]+)@([^:/\s]+):(\d{2,5})\s*(.*)$/i)
    if (url) {
      entry = { user: url[1], pass: url[2], host: url[3], port: Number(url[4]), label: url[5].trim() }
    } else {
      const parts = line.split(/\s+/)
      if (parts.length >= 4 && /^\d{2,5}$/.test(parts[1])) {
        entry = { host: parts[0], port: Number(parts[1]), user: parts[2], pass: parts[3], label: parts.slice(4).join(' ') }
      }
      if (!entry) {
        const bare = line.match(/^(?:https?:\/\/)?([a-z0-9.-]+):(\d{2,5})(?:\s+(.*))?$/i)
        if (bare) entry = { host: bare[1], port: Number(bare[2]), user: '', pass: '', label: (bare[3] || '').trim() }
      }
    }
    if (!entry || !/^[a-z0-9.-]+$/i.test(entry.host) || entry.port < 1 || entry.port > 65535) continue
    entry.id = `${entry.host}:${entry.port}`
    if (!out.some((p) => p.id === entry.id)) out.push(entry)
  }
  return out
}

function loadBoard(force) {
  if (!force && Date.now() - board.at < BOARD_TTL) return Promise.resolve(board.map)
  if (!loading) {
    loading = fbGet(BOARD)
      .then((row) => {
        board = { at: Date.now(), map: row && typeof row === 'object' ? row : {} }
      })
      .catch(() => {
        board = { at: Date.now(), map: board.map }
      })
      .then(() => board.map)
      .finally(() => {
        loading = null
      })
  }
  return loading
}

function view(k) {
  const a = board.map[k] || {}
  const b = local[k] || {}
  const af = Number(a.f) || 0
  const bf = Number(b.f) || 0
  const r = bf >= af ? Number(b.r) || Number(a.r) || 0 : Number(a.r) || 0
  return { l: Math.max(a.l || 0, b.l || 0), d: Math.max(a.d || 0, b.d || 0), w: Math.max(a.w || 0, b.w || 0), c: Math.max(a.c || 0, b.c || 0), f: Math.max(af, bf), r }
}

function load(k) {
  const u = used[k]
  return u && Date.now() - u.at <= WINDOW_MS ? u.n : 0
}

function mark(proxy, field, value) {
  const k = pid(proxy.id)
  local[k] = { ...(local[k] || {}), [field]: value }
  return fbPut(`${BOARD}/${k}/${field}`, value).catch(() => false)
}

export function markLimited(proxy, ms) {
  return mark(proxy, 'l', Date.now() + (ms || LIMIT_MS))
}

export function markDead(proxy, ms) {
  return mark(proxy, 'd', Date.now() + (ms || DEAD_MS))
}

export function markWarm(proxy) {
  if (!proxy) return Promise.resolve(false)
  if (Date.now() - view(pid(proxy.id)).w < 600000) return Promise.resolve(false)
  return mark(proxy, 'w', Date.now())
}

export function markFast(proxy, ms) {
  if (!proxy) return Promise.resolve(false)
  const k = pid(proxy.id)
  const now = Date.now()
  const rtt = Math.max(1, Math.round(ms))
  local[k] = { ...(local[k] || {}), f: now, r: rtt }
  if (now - (fastWrite[k] || 0) < 45000) return Promise.resolve(false)
  fastWrite[k] = now
  return Promise.all([fbPut(`${BOARD}/${k}/f`, now), fbPut(`${BOARD}/${k}/r`, rtt)]).catch(() => false)
}

export async function filterOpen(list) {
  await loadBoard()
  const now = Date.now()
  return list.filter((p) => {
    const s = view(pid(p.id))
    return Math.max(s.l, s.d) <= now
  })
}

export async function pruneBoard() {
  const map = await loadBoard(true)
  const now = Date.now()
  const keep = {}
  let total = 0
  let kept = 0
  for (const [k, v] of Object.entries(map || {})) {
    total++
    if (!v || typeof v !== 'object') continue
    const out = {}
    if ((v.l || 0) > now) out.l = v.l
    if ((v.d || 0) > now) out.d = v.d
    if (now - (v.w || 0) < 3600000) out.w = v.w
    if (now - (v.c || 0) < CHALLENGE_MS) out.c = v.c
    if (now - (v.f || 0) < FAST_MS * 4) {
      out.f = v.f
      out.r = v.r
    }
    if (Object.keys(out).length) {
      keep[k] = out
      kept++
    }
  }
  if (total - kept < 40) return { total, kept, pruned: 0 }
  await fbPut(BOARD, kept)
  board = { at: Date.now(), map: kept }
  return { total, kept, pruned: total - kept }
}

export function markChallenged(proxy) {
  if (!proxy) return Promise.resolve(false)
  if (Date.now() - view(pid(proxy.id)).c < CHALLENGE_MS) return Promise.resolve(false)
  return mark(proxy, 'c', Date.now())
}

export function noteUse(proxy) {
  const k = pid(proxy.id)
  const u = used[k]
  if (!u || Date.now() - u.at > WINDOW_MS) used[k] = { n: 1, at: Date.now() }
  else u.n++
  if (proxy.seed) fbPut(`${PIN}/${k}`, proxy.id).catch(() => false)
}

export async function isOpen(proxy) {
  await loadBoard()
  const s = view(pid(proxy.id))
  return Math.max(s.l, s.d) <= Date.now()
}

export async function pickProxy(opts) {
  const exclude = (opts && opts.exclude) || []
  const [config] = await Promise.all([loadProxyConfig(), loadBoard()])
  const now = Date.now()
  const open = []
  let until = 0
  for (const p of config.list) {
    const k = pid(p.id)
    const s = view(k)
    const hold = Math.max(s.l, s.d)
    if (hold > now) {
      until = until ? Math.min(until, hold) : hold
      continue
    }
    if (exclude.includes(k)) continue
    const fast = s.f > 0 && now - s.f < FAST_MS && s.r > 0 && s.r < FAST_MAX_RTT
    open.push({ p, tier: fast ? -1 : s.w > 0 ? 0 : now - s.c < CHALLENGE_MS ? 2 : 1, n: load(k), r: fast ? s.r : 0 })
  }
  if (!open.length) return { proxy: null, until, total: config.list.length }
  const top = Math.min(...open.map((o) => o.tier))
  const pool = open.filter((o) => o.tier === top)
  const low = Math.min(...pool.map((o) => o.n))
  let best = pool.filter((o) => o.n === low)
  if (top === -1) best = best.sort((a, b) => a.r - b.r).slice(0, 4)
  return { proxy: best[Math.floor(Math.random() * best.length)].p, until, total: config.list.length }
}

export async function summary() {
  const [config] = await Promise.all([loadProxyConfig(), loadBoard(true)])
  const now = Date.now()
  const out = { total: config.list.length, source: seedMemo.source, age_ms: seedMemo.got ? now - seedMemo.got : null, ready: 0, limited: 0, dead: 0, warm: 0, challenged: 0, next_ready_in_s: null }
  let next = 0
  for (const p of config.list) {
    const s = view(pid(p.id))
    if (s.l > now) out.limited++
    else if (s.d > now) out.dead++
    else out.ready++
    if (s.w > 0) out.warm++
    else if (now - s.c < CHALLENGE_MS) out.challenged++
    const hold = Math.max(s.l, s.d)
    if (hold > now) next = next ? Math.min(next, hold) : hold
  }
  if (!out.ready && next) out.next_ready_in_s = Math.max(1, Math.ceil((next - now) / 1000))
  return out
}
