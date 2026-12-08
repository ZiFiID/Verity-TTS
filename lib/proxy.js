import { fbGet, fbPut } from './fb.js'
import { seal, unseal, canSeal } from './secure.js'

const PATH = 'verity/proxy'
let memo = null

function empty() {
  return { selected: null, list: [] }
}

export async function loadProxyConfig() {
  if (memo && Date.now() - memo.at < 20000) return memo.config
  if (!canSeal()) return empty()
  try {
    const row = await fbGet(PATH)
    const data = row && row.v ? unseal(row.v) : null
    const config = data ? { selected: data.selected || null, list: Array.isArray(data.list) ? data.list : [] } : empty()
    memo = { at: Date.now(), config }
    return config
  } catch {
    return memo ? memo.config : empty()
  }
}

export async function saveProxyConfig(config) {
  if (!canSeal()) return false
  try {
    await fbPut(PATH, { v: seal(config), at: Date.now() })
    memo = { at: Date.now(), config }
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
