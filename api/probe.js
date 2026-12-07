import { timingSafeEqual } from 'node:crypto'
import { getSolvePage } from '../lib/browser.js'
import { BOARD_ID, BOARD_URL } from '../lib/config.js'

function authorized(req) {
  const key = process.env.VERITY_ADMIN_KEY
  const given = (req.query && req.query.key) || (req.headers.authorization || '').replace(/^Bearer /, '')
  if (!key || !given) return false
  const a = Buffer.from(String(given))
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

const HOOK = () => {
  if (window.__hooked) {
    window.__calls = []
    return
  }
  window.__hooked = true
  window.__calls = []
  const keep = (row) => {
    if (/\/api\/|\/livewire|\/tts/.test(row.u) && !/recommendation|detective|country/.test(row.u)) window.__calls.push(row)
  }
  const of = window.fetch
  window.fetch = function (input, init) {
    const u = typeof input === 'string' ? input : input.url
    keep({ k: 'fetch', m: (init && init.method) || 'GET', u: String(u).slice(0, 200), b: String((init && init.body) || '').slice(0, 600), h: JSON.stringify((init && init.headers) || {}).slice(0, 400), at: Date.now() })
    return of.apply(this, arguments)
  }
  const open = XMLHttpRequest.prototype.open
  const send = XMLHttpRequest.prototype.send
  const setH = XMLHttpRequest.prototype.setRequestHeader
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__r = { k: 'xhr', m, u: String(u).slice(0, 200), h: {} }
    return open.apply(this, arguments)
  }
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (this.__r && !/^(cookie|x-xsrf-token)$/i.test(k)) this.__r.h[k] = String(v).slice(0, 80)
    return setH.apply(this, arguments)
  }
  XMLHttpRequest.prototype.send = function (body) {
    if (this.__r) keep({ ...this.__r, h: JSON.stringify(this.__r.h), b: String(body || '').slice(0, 600), at: Date.now() })
    return send.apply(this, arguments)
  }
}

// Mengukur waktu antrean situs: created -> started -> completed (tanpa UI, langsung lewat fetch di dalam halaman)
async function speedTest(page, { text, language, speed, budgetMs, boardId }) {
  return page.evaluate(
    async (id, body, budget) => {
      const t0 = Date.now()
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const xsrf = () => decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '')
      const headers = () => ({ 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'X-XSRF-TOKEN': xsrf() })
      const payload = { phrase_text: body.text, speed: body.speed }
      if (body.language) payload.language = body.language
      const q = await fetch(`/api/v1/boards/${id}/tts_phrase`, { method: 'POST', headers: headers(), body: JSON.stringify(payload) })
      const qj = await q.json().catch(() => null)
      const phraseId = qj && qj.data && qj.data.tts_phrase_id
      if (!phraseId) return { ok: false, stage: 'queue', status: q.status, body: JSON.stringify(qj).slice(0, 300) }
      const marks = { queuedAt: Date.now() - t0 }
      for (let i = 0; i < 200 && Date.now() - t0 < budget; i++) {
        await sleep(i < 4 ? 250 : 500)
        const r = await fetch(`/api/v1/tts/phrases/${phraseId}`, { headers: headers() }).catch(() => null)
        if (!r || !r.ok) continue
        const d = (await r.json().catch(() => ({}))).data
        if (!d) continue
        if (d.started_at && marks.startedAt === undefined) marks.startedAt = Date.now() - t0
        if (d.failed_at) return { ok: false, stage: 'failed', phraseId, marks }
        if (d.completed_at && d.sound) {
          marks.doneAt = Date.now() - t0
          return { ok: true, phraseId, marks, created: d.created_at, started: d.started_at, completed: d.completed_at, durationMs: d.sound.sound_duration }
        }
      }
      return { ok: false, stage: 'timeout', phraseId, marks, waited: Date.now() - t0 }
    },
    boardId,
    { text, language, speed },
    budgetMs
  )
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' })
  const q = req.query || {}
  try {
    const page = await getSolvePage()
    await new Promise((r) => setTimeout(r, Math.min(Number(q.pre) || 2500, 30000)))
    if (q.a === 'shot') {
      const image = await page.screenshot({ type: 'jpeg', quality: 60 })
      res.setHeader('Content-Type', 'image/jpeg')
      return res.status(200).send(image)
    }
    if (q.a === 'cookies') {
      const all = await page.cookies('https://www.101soundboards.com').catch(() => [])
      return res.status(200).json({ ok: true, cookies: all.map((c) => ({ n: c.name, httpOnly: c.httpOnly, exp: c.expires, len: String(c.value).length })) })
    }
    if (q.a === 'speed') {
      const t0 = Date.now()
      let reset = false
      if (q.newsess === '1') {
        const all = await page.cookies('https://www.101soundboards.com').catch(() => [])
        const drop = all.filter((c) => c.name !== 'cf_clearance')
        if (drop.length) await page.deleteCookie(...drop).catch(() => {})
        await page.goto(BOARD_URL, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {})
        await page.waitForFunction(() => /XSRF-TOKEN=/.test(document.cookie), { timeout: 8000 }).catch(() => {})
        reset = true
      }
      const out = await speedTest(page, {
        text: String(q.text || 'Quick test').slice(0, 200),
        language: q.lang ? String(q.lang) : null,
        speed: Number(q.speed) || 1,
        budgetMs: Math.min(Number(q.budget) || 38000, 48000),
        boardId: BOARD_ID
      })
      return res.status(200).json({ ...out, newsess: reset, setupMs: Date.now() - t0 })
    }
    if (q.a === 'html') {
      const html = await page.evaluate(() => {
        const all = [...document.querySelectorAll('*')]
        const hit = all.find((e) => e.children.length === 0 && /say anything/i.test(e.textContent || ''))
        let node = hit
        for (let i = 0; i < 4 && node && node.parentElement; i++) node = node.parentElement
        return node ? node.outerHTML.slice(0, 6000) : 'not found: ' + document.title + ' / ' + document.body.innerText.slice(0, 300)
      })
      return res.status(200).json({ ok: true, html })
    }
    if (q.a === 'dom') {
      const items = await page.evaluate(() =>
        [...document.querySelectorAll('textarea,input,button,select,[contenteditable=true]')]
          .map((e) => {
            const r = e.getBoundingClientRect()
            return { t: e.tagName.toLowerCase(), id: e.id, n: e.name || '', c: String(e.className || '').slice(0, 50), p: e.placeholder || '', x: String(e.innerText || e.value || '').trim().slice(0, 30), y: Math.round(r.top + scrollY), w: Math.round(r.width) }
          })
          .filter((o) => o.w > 0)
          .slice(0, 90)
      )
      return res.status(200).json({ ok: true, items })
    }
    if (q.a === 'js') {
      const out = await page.evaluate(async (needle) => {
        const srcs = [...document.querySelectorAll('script[src]')].map((s) => s.src).filter((s) => /\/build\/assets\//.test(s))
        const hits = []
        for (const s of srcs) {
          const t = await fetch(s).then((r) => r.text()).catch(() => '')
          let i = t.indexOf(needle)
          let n = 0
          while (i >= 0 && n < 3) {
            hits.push({ s: s.split('/').pop(), c: t.slice(Math.max(0, i - 500), i + 700) })
            i = t.indexOf(needle, i + needle.length)
            n++
          }
        }
        return { srcs: srcs.map((s) => s.split('/').pop()), hits: hits.slice(0, 6) }
      }, String(q.needle || 'tts_phrase'))
      return res.status(200).json({ ok: true, ...out })
    }
    if (q.a === 'probe') {
      const sel = String(q.sel || 'textarea')
      const btn = String(q.btn || 'generate')
      const text = String(q.text || 'Hello there').slice(0, 200)
      await page.waitForSelector(sel, { timeout: 25000 })
      await page.evaluate(HOOK)
      await page.evaluate(
        (s, t) => {
          const e = document.querySelector(s)
          e.scrollIntoView({ block: 'center' })
          e.focus()
          const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
          set.call(e, t)
          e.dispatchEvent(new Event('input', { bubbles: true }))
        },
        sel,
        text
      )
      await new Promise((r) => setTimeout(r, 400))
      const handle = await page.evaluateHandle((b) => {
        const re = new RegExp(b, 'i')
        return [...document.querySelectorAll('button,a,input[type=submit]')].find((e) => re.test(String(e.innerText || e.value || '').trim())) || null
      }, btn)
      const el = handle.asElement()
      let clicked = null
      let state = null
      if (el) {
        await el.evaluate((n) => n.scrollIntoView({ block: 'center' }))
        state = await el.evaluate((n) => ({
          disabled: n.disabled,
          ta: (document.querySelector('textarea[name=phrase_text]') || {}).value,
          online: navigator.onLine,
          echo: window.Echo && window.Echo.connector && window.Echo.connector.pusher ? window.Echo.connector.pusher.connection.state : 'no-echo'
        }))
        await el.click().catch(() => {})
        clicked = await el.evaluate((n) => String(n.innerText || n.value || '').trim().slice(0, 40))
      }
      const t0 = Date.now()
      await new Promise((r) => setTimeout(r, Math.min(Number(q.wait) || 8000, 25000)))
      const calls = await page.evaluate(() => window.__calls)
      const notes = await page.evaluate(() =>
        [...document.querySelectorAll('.alert,.toast,[role=alert],.modal.show,.invalid-feedback,.p-toast-message,.swal2-popup')]
          .map((e) => String(e.innerText || '').trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 6)
      )
      return res.status(200).json({ ok: true, clicked, state, waited: Date.now() - t0, calls, notes })
    }
    return res.status(400).json({ ok: false, error: 'unknown_action' })
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'probe_error', message: e.message })
  }
}
