// Klien Firebase Realtime Database lewat REST (tanpa SDK). Seluruh data TTS, sesi, dan proxy disimpan di sini.
const DEFAULT_URL = 'https://bot-database-8e9a2-default-rtdb.firebaseio.com'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function base() {
  return (process.env.FIREBASE_DB_URL || DEFAULT_URL).replace(/\/+$/, '')
}

function link(path, extra) {
  const p = String(path).replace(/^\/+|\/+$/g, '')
  const qs = []
  if (process.env.FIREBASE_AUTH) qs.push(`auth=${encodeURIComponent(process.env.FIREBASE_AUTH)}`)
  if (extra) qs.push(extra)
  return `${base()}/${p}.json${qs.length ? `?${qs.join('&')}` : ''}`
}

async function request(method, path, body, extra, timeoutMs) {
  let lastError = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(link(path, extra), {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs || 15000)
      })
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`firebase_${res.status}`)
        await res.arrayBuffer().catch(() => {})
        await sleep(250 * (attempt + 1))
        continue
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 160)
        const err = new Error(`firebase_${res.status} ${detail}`)
        err.final = true
        throw err
      }
      return res
    } catch (e) {
      lastError = e
      if (e && e.final) throw e
      await sleep(250 * (attempt + 1))
    }
  }
  throw lastError || new Error('firebase_failed')
}

export async function fbGet(path) {
  const res = await request('GET', path)
  const text = await res.text()
  return text === 'null' || !text ? null : JSON.parse(text)
}

export async function fbPut(path, data) {
  await request('PUT', path, data, 'print=silent', 20000)
  return true
}

export async function fbDel(path) {
  await request('DELETE', path, undefined, 'print=silent')
  return true
}
