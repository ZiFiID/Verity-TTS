import { createHash } from 'node:crypto'
import { put, head } from '@vercel/blob'

const PREFIX = 'verity-cache/'
const TTL_MS = 24 * 3600 * 1000

export function cacheKey(text, language, speed) {
  return createHash('sha256').update(JSON.stringify([text, language, speed])).digest('hex').slice(0, 32)
}

export async function readCache(key) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null
  try {
    const meta = await head(`${PREFIX}${key}.mp3`)
    if (Date.now() - new Date(meta.uploadedAt).getTime() > TTL_MS) return null
    const r = await fetch(meta.url, { cache: 'no-store' })
    if (!r.ok) return null
    const mp3 = Buffer.from(await r.arrayBuffer())
    return mp3.length > 800 ? mp3 : null
  } catch {
    return null
  }
}

export async function writeCache(key, mp3) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false
  try {
    await put(`${PREFIX}${key}.mp3`, mp3, { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'audio/mpeg' })
    return true
  } catch {
    return false
  }
}
