import { timingSafeEqual } from 'node:crypto'
import { getSolvePage, netLog } from '../lib/browser.js'

function authorized(req) {
  const key = process.env.VERITY_ADMIN_KEY
  const given = (req.query && req.query.key) || (req.headers.authorization || '').replace(/^Bearer /, '')
  if (!key || !given) return false
  const a = Buffer.from(String(given))
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' })
  const q = req.query || {}
  try {
    const page = await getSolvePage()
    await new Promise((r) => setTimeout(r, Math.min(Number(q.pre) || 2500, 30000)))
    if (q.a === 'html') {
      const html = await page.evaluate(() => {
        const all = [...document.querySelectorAll('*')]
        const hit = all.find((e) => e.children.length === 0 && /say anything/i.test(e.textContent || ''))
        let node = hit
        for (let i = 0; i < 4 && node && node.parentElement; i++) node = node.parentElement
        return node ? node.outerHTML.slice(0, 6000) : 'not found: ' + document.title + ' / ' + document.body.innerText.slice(0, 300)
      })
      return res.status(200).json({ ok: true, html, net: netLog() })
    }
    if (q.a === 'dom') {
      const items = await page.evaluate(() =>
        [...document.querySelectorAll('textarea,input,button,select,[contenteditable=true]')]
          .map((e) => {
            const r = e.getBoundingClientRect()
            return {
              t: e.tagName.toLowerCase(),
              id: e.id,
              n: e.name || '',
              c: String(e.className || '').slice(0, 50),
              p: e.placeholder || '',
              x: String(e.innerText || e.value || '').trim().slice(0, 30),
              y: Math.round(r.top + scrollY),
              w: Math.round(r.width)
            }
          })
          .filter((o) => o.w > 0)
          .slice(0, 90)
      )
      return res.status(200).json({ ok: true, items })
    }
    if (q.a === 'probe') {
      const sel = String(q.sel || 'textarea')
      const btn = String(q.btn || 'generate')
      const text = String(q.text || 'Hello there').slice(0, 200)
      await page.waitForSelector(sel, { timeout: 15000 })
      await page.click(sel, { clickCount: 3 }).catch(() => {})
      await page.keyboard.type(text, { delay: 10 })
      const handle = await page.evaluateHandle((b) => {
        const re = new RegExp(b, 'i')
        return [...document.querySelectorAll('button,a,input[type=submit]')].find((e) => re.test(String(e.innerText || e.value || '').trim())) || null
      }, btn)
      const el = handle.asElement()
      let clicked = null
      if (el) {
        await el.evaluate((n) => n.scrollIntoView({ block: 'center' }))
        await el.click().catch(() => {})
        clicked = await el.evaluate((n) => String(n.innerText || n.value || '').trim().slice(0, 40))
      }
      const t0 = Date.now()
      await new Promise((r) => setTimeout(r, Math.min(Number(q.wait) || 8000, 25000)))
      return res.status(200).json({ ok: true, clicked, waited: Date.now() - t0, net: netLog() })
    }
    return res.status(400).json({ ok: false, error: 'unknown_action' })
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'probe_error', message: e.message, net: netLog() })
  }
}
