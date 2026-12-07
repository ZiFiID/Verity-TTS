import { put, list, del } from '@vercel/blob'

const PREFIX = 'verity-proxy/'

function empty() {
  return { selected: null, list: [] }
}

export async function loadProxyConfig() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return empty()
  try {
    const { blobs } = await list({ prefix: PREFIX })
    if (!blobs.length) return empty()
    const latest = blobs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt))[0]
    const res = await fetch(latest.url, { cache: 'no-store' })
    if (!res.ok) return empty()
    const data = await res.json()
    return { selected: data.selected || null, list: Array.isArray(data.list) ? data.list : [] }
  } catch {
    return empty()
  }
}

export async function saveProxyConfig(config) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false
  try {
    const { blobs } = await list({ prefix: PREFIX })
    await put(`${PREFIX}config.json`, JSON.stringify(config), {
      access: 'public',
      addRandomSuffix: true,
      contentType: 'application/json',
      cacheControlMaxAge: 60
    })
    if (blobs.length) await del(blobs.map((b) => b.url))
    return true
  } catch {
    return false
  }
}

export async function activeProxy() {
  const config = await loadProxyConfig()
  return config.list.find((p) => p.id === config.selected) || null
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
    }
    if (!entry || !/^[a-z0-9.-]+$/i.test(entry.host) || entry.port < 1 || entry.port > 65535) continue
    entry.id = `${entry.host}:${entry.port}`
    if (!out.some((p) => p.id === entry.id)) out.push(entry)
  }
  return out
}
