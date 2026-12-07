import { put, list, del } from '@vercel/blob'

const PREFIX = 'verity-session/'

function enabled() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN)
}

export async function loadSession() {
  if (!enabled()) return null
  try {
    const { blobs } = await list({ prefix: PREFIX })
    if (!blobs.length) return null
    const latest = blobs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt))[0]
    const res = await fetch(latest.url, { cache: 'no-store' })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

export async function saveSession(data) {
  if (!enabled()) return false
  try {
    const { blobs } = await list({ prefix: PREFIX })
    await put(`${PREFIX}session.json`, JSON.stringify(data), {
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
