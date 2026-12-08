import { timingSafeEqual } from 'node:crypto'
import { getSolvePage, resetPage, persist, isCleared, currentProxyId, netLog } from '../lib/browser.js'
import { loadProxyConfig, saveProxyConfig, parseProxies } from '../lib/proxy.js'
import { BOARD_URL } from '../lib/config.js'

const WIDTH = 1366
const HEIGHT = 768
const KEYS = ['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']
let lastSave = 0

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Verity Session</title>
<style>
body{margin:0;background:#111;color:#eee;font:14px system-ui,sans-serif}
.bar{padding:8px;display:flex;gap:6px;flex-wrap:wrap}
button,input,select{font:inherit;padding:9px 12px;border:0;border-radius:6px}
input,select{flex:1;min-width:120px}
#s{padding:6px 10px;opacity:.85}
img{width:100%;display:block;touch-action:manipulation;background:#000;min-height:120px}
</style>
</head>
<body>
<div class="bar">
<select id="p"></select>
<button id="use">Use proxy</button>
<button id="addp">Add proxies</button>
</div>
<div class="bar">
<button id="save">Save session</button>
<button id="reload">Reload</button>
<input id="t" placeholder="Type text">
<button id="send">Send</button>
<button id="enter">Enter</button>
</div>
<div id="s">Starting browser...</div>
<img id="shot" alt="">
<script>
var K = new URLSearchParams(location.search).get('key') || '';
var img = document.getElementById('shot');
var st = document.getElementById('s');
var sel = document.getElementById('p');
var last = '';
function u(a) { return '/solve?a=' + a + '&key=' + encodeURIComponent(K); }
function post(a, body) {
  return fetch(u(a), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(function (r) { return r.json(); })
    .catch(function () { return {}; });
}
function shot() {
  fetch(u('shot') + '&t=' + Date.now())
    .then(function (r) { if (!r.ok) throw 0; return r.blob(); })
    .then(function (b) {
      var n = URL.createObjectURL(b);
      img.src = n;
      if (last) URL.revokeObjectURL(last);
      last = n;
    })
    .catch(function () {})
    .then(function () { setTimeout(shot, 900); });
}
function status() {
  fetch(u('status'))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      st.textContent = (d.title || '') + ' | Cloudflare: ' + (d.cleared ? 'cleared' : 'pending') + ' | proxy: ' + (d.proxy || 'direct') + (d.saved ? ' | session saved' : '');
    })
    .catch(function () {})
    .then(function () { setTimeout(status, 3000); });
}
function proxies() {
  fetch(u('proxies'))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      sel.innerHTML = '';
      var o = document.createElement('option');
      o.value = '';
      o.textContent = 'Direct (no proxy)';
      sel.appendChild(o);
      (d.list || []).forEach(function (p) {
        var e = document.createElement('option');
        e.value = p.id;
        e.textContent = (p.label || p.host) + ' - ' + p.id;
        sel.appendChild(e);
      });
      sel.value = d.selected || '';
    })
    .catch(function () {});
}
img.addEventListener('click', function (e) {
  var r = img.getBoundingClientRect();
  post('click', { x: (e.clientX - r.left) / r.width * ${WIDTH}, y: (e.clientY - r.top) / r.height * ${HEIGHT} });
});
document.getElementById('use').onclick = function () {
  post('proxy_set', { id: sel.value }).then(function (d) { st.textContent = d.ok ? 'Proxy saved, restarting the browser' : 'Could not save the proxy'; });
};
document.getElementById('addp').onclick = function () {
  var t = prompt('Paste proxies, one per line: host port user pass label');
  if (t) post('proxy_add', { text: t }).then(function (d) { st.textContent = d.ok ? d.count + ' proxies saved' : 'Could not save the list'; proxies(); });
};
document.getElementById('save').onclick = function () {
  post('save').then(function (d) { st.textContent = d.saved ? 'Session saved' : 'Nothing to save yet'; });
};
document.getElementById('reload').onclick = function () { post('reload'); };
document.getElementById('send').onclick = function () {
  var t = document.getElementById('t');
  post('type', { text: t.value });
  t.value = '';
};
document.getElementById('enter').onclick = function () { post('key', { key: 'Enter' }); };
proxies();
shot();
status();
</script>
</body>
</html>`

function authorized(req) {
  const key = process.env.VERITY_ADMIN_KEY
  const given = (req.query && req.query.key) || (req.headers.authorization || '').replace(/^Bearer /, '')
  if (!key || !given) return false
  const a = Buffer.from(String(given))
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

function clamp(value, max) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' })
  const action = req.query.a
  if (!action) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).send(PAGE)
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  try {
    if (action === 'net') return res.status(200).json({ ok: true, net: netLog() })
    if (action === 'proxies') {
      const config = await loadProxyConfig()
      return res.status(200).json({
        ok: true,
        selected: config.selected,
        free: config.list.filter((p) => p.seed).length,
        list: config.list.filter((p) => !p.seed).map((p) => ({ id: p.id, host: p.host, port: p.port, label: p.label }))
      })
    }
    if (action === 'proxy_add') {
      const parsed = parseProxies(body.text)
      if (!parsed.length) return res.status(400).json({ ok: false, error: 'no_valid_proxy' })
      const config = await loadProxyConfig()
      const selected = parsed.some((p) => p.id === config.selected) ? config.selected : null
      const saved = await saveProxyConfig({ selected, list: parsed })
      return res.status(200).json({ ok: saved, count: parsed.length })
    }
    if (action === 'proxy_set') {
      const id = body.id ? String(body.id) : null
      const config = await loadProxyConfig()
      if (id && !config.list.some((p) => p.id === id)) return res.status(404).json({ ok: false, error: 'unknown_proxy' })
      const saved = await saveProxyConfig({ selected: id, list: config.list })
      await resetPage()
      return res.status(200).json({ ok: saved, selected: id })
    }
    const page = await getSolvePage()
    if (action === 'shot') {
      const image = await page.screenshot({ type: 'jpeg', quality: 55 })
      res.setHeader('Content-Type', 'image/jpeg')
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).send(image)
    }
    if (action === 'click') {
      await page.mouse.click(clamp(body.x, WIDTH), clamp(body.y, HEIGHT))
      return res.status(200).json({ ok: true })
    }
    if (action === 'type') {
      await page.keyboard.type(String(body.text || '').slice(0, 200), { delay: 15 })
      return res.status(200).json({ ok: true })
    }
    if (action === 'key') {
      if (!KEYS.includes(body.key)) return res.status(400).json({ ok: false, error: 'key_not_allowed' })
      await page.keyboard.press(body.key)
      return res.status(200).json({ ok: true })
    }
    if (action === 'reload') {
      await page.goto(BOARD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
      return res.status(200).json({ ok: true })
    }
    if (action === 'save') {
      return res.status(200).json({ ok: true, saved: await persist(page) })
    }
    if (action === 'close') {
      await resetPage()
      return res.status(200).json({ ok: true })
    }
    if (action === 'status') {
      const cookies = await page.cookies('https://www.101soundboards.com').catch(() => [])
      const clearance = cookies.some((c) => c.name === 'cf_clearance')
      const cleared = await isCleared(page)
      let saved = false
      if (clearance && cleared && Date.now() - lastSave > 60000) {
        saved = await persist(page)
        if (saved) lastSave = Date.now()
      }
      return res.status(200).json({
        ok: true,
        title: await page.title().catch(() => ''),
        cleared: clearance && cleared,
        proxy: currentProxyId(),
        saved
      })
    }
    return res.status(400).json({ ok: false, error: 'unknown_action' })
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'solver_error', message: e.message })
  }
}
