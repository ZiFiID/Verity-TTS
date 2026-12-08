import { timingSafeEqual } from 'node:crypto'
import { ProxyAgent, fetch as ufetch } from 'undici'
import { list, del } from '@vercel/blob'
import { loadSession, saveSession } from '../lib/session.js'
import { activeProxy, loadProxyConfig, saveProxyConfig } from '../lib/proxy.js'
import { runTts } from '../lib/site.js'
import { BOARD_URL, UA } from '../lib/config.js'

const ORIGIN = 'https://www.101soundboards.com'

function authorized(req) {
  const key = process.env.VERITY_ADMIN_KEY
  const given = (req.query && req.query.key) || (req.headers.authorization || '').replace(/^Bearer /, '')
  if (!key || !given) return false
  const a = Buffer.from(String(given))
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function hit(url, cookie, agent, extra) {
  const t0 = Date.now()
  try {
    const res = await ufetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': process.env.VERITY_UA || UA,
        Accept: 'application/json, text/plain, */*',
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
        Cookie: cookie,
        ...(extra || {})
      },
      dispatcher: agent || undefined,
      signal: AbortSignal.timeout(15000),
      redirect: 'manual'
    })
    const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
    const body = (await res.text().catch(() => '')).slice(0, 160)
    return { status: res.status, cfMitigated: res.headers.get('cf-mitigated'), setCookies: lines.map((l) => l.split('=')[0]), ms: Date.now() - t0, body }
  } catch (e) {
    return { error: String((e && e.cause && e.cause.code) || (e && e.message) || e).slice(0, 120), ms: Date.now() - t0 }
  }
}

async function latestBlob(prefix) {
  const { blobs } = await list({ prefix })
  if (!blobs.length) return null
  const newest = [...blobs].sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt))[0]
  const res = await fetch(newest.url, { cache: 'no-store' })
  return res.ok ? res.json() : null
}

async function purgeBlobs(prefixes) {
  let removed = 0
  for (const prefix of prefixes) {
    for (let round = 0; round < 50; round++) {
      const { blobs } = await list({ prefix, limit: 500 })
      if (!blobs.length) break
      await del(blobs.map((b) => b.url))
      removed += blobs.length
    }
  }
  return removed
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' })
  const q = req.query || {}
  try {
    if (q.a === 'migrate') {
      const out = { ok: true }
      const oldSession = await latestBlob('verity-session/').catch((e) => ({ error: e.message }))
      const oldProxy = await latestBlob('verity-proxy/').catch((e) => ({ error: e.message }))
      out.session = { found: Boolean(oldSession && !oldSession.error) }
      out.proxy = { found: Boolean(oldProxy && !oldProxy.error) }
      if (out.session.found) out.session.saved = await saveSession(oldSession)
      if (out.proxy.found) out.proxy.saved = await saveProxyConfig({ selected: oldProxy.selected || null, list: Array.isArray(oldProxy.list) ? oldProxy.list : [] })
      const checkSession = await loadSession()
      const checkProxy = await loadProxyConfig()
      out.verify = { session: Boolean(checkSession && checkSession.cookies), proxies: checkProxy.list.length, selected: checkProxy.selected }
      const safe = (!out.session.found || out.verify.session) && (!out.proxy.found || out.verify.proxies > 0)
      if (q.purge === '1') {
        if (!safe) return res.status(409).json({ ...out, purged: 0, error: 'verify_failed_not_purged' })
        out.purged = await purgeBlobs(['verity/', 'verity-cache/', 'verity-session/', 'verity-proxy/'])
      }
      return res.status(200).json(out)
    }
    if (q.a === 'run') {
      const t0 = Date.now()
      const wait = Math.min(Math.max(Number(q.wait) || 20, 3), 50)
      try {
        const out = await runTts({
          text: String(q.text || 'Quick test').slice(0, 200),
          language: q.lang ? String(q.lang) : null,
          speed: Number(q.speed) || 1,
          job: String(q.job || '').replace(/[^\d,]/g, ''),
          waitMs: wait * 1000,
          hedge: Number(q.hedge) || 1
        })
        return res.status(200).json({
          ok: true,
          pending: Boolean(out.pending),
          phraseId: out.phraseId,
          info: out.info || null,
          polls: out.polls,
          via: out.via || null,
          notes: out.notes || [],
          bytes: out.mp3 ? out.mp3.length : 0,
          durationMs: out.durationMs || null,
          tookMs: Date.now() - t0
        })
      } catch (e) {
        return res.status(200).json({ ok: false, error: e.code || 'error', message: String(e.message).slice(0, 400), tookMs: Date.now() - t0 })
      }
    }
    const [proxy, saved] = await Promise.all([activeProxy(), loadSession()])
    const out = {
      ok: true,
      proxy: proxy ? proxy.id : null,
      session: saved
        ? {
            ageSec: Math.round((Date.now() - (saved.savedAt || 0)) / 1000),
            proxy: saved.proxy || null,
            cookies: (saved.cookies || []).map((c) => ({ n: c.name, exp: c.expires ? Math.round(c.expires - Date.now() / 1000) : null }))
          }
        : null
    }
    if (!saved) return res.status(200).json({ ...out, note: 'no_saved_session' })
    const jar = (saved.cookies || []).filter((c) => c && c.name && c.value)
    const cookie = jar.map((c) => `${c.name}=${c.value}`).join('; ')
    const agent = proxy
      ? new ProxyAgent({ uri: `http://${proxy.host}:${proxy.port}`, token: `Basic ${Buffer.from(`${proxy.user}:${proxy.pass}`).toString('base64')}` })
      : null
    out.stats = await hit(`${ORIGIN}/api/v1/tts/stats`, cookie, agent)
    out.board = await hit(BOARD_URL, cookie, agent, { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' })
    if (agent) await agent.close().catch(() => {})
    return res.status(200).json(out)
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'diag_error', message: e.message })
  }
}
