import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { put, del, head, list } from '@vercel/blob'
import { TTL_SECONDS } from './config.js'

function secret() {
  return process.env.VERITY_SECRET || process.env.BLOB_READ_WRITE_TOKEN || 'verity-dev'
}

function sign(id, exp) {
  return createHmac('sha256', secret()).update(`${id}.${exp}`).digest('hex').slice(0, 32)
}

export function verify(id, exp, sig) {
  if (!/^[a-f0-9]{24}$/.test(id || '') || !/^\d+$/.test(exp || '') || !sig) return false
  const a = Buffer.from(sign(id, exp))
  const b = Buffer.from(String(sig))
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function saveTemp(mp4, base) {
  const id = randomBytes(12).toString('hex')
  const exp = Date.now() + TTL_SECONDS * 1000
  await put(`verity/${id}.mp4`, mp4, { access: 'public', addRandomSuffix: false, contentType: 'video/mp4' })
  const url = `${base}/f?id=${id}&exp=${exp}&sig=${sign(id, exp)}`
  return { id, exp, url }
}

export async function readTemp(id) {
  const meta = await head(`verity/${id}.mp4`)
  const r = await fetch(meta.url)
  return Buffer.from(await r.arrayBuffer())
}

export async function dropTemp(id) {
  await del(`verity/${id}.mp4`).catch(() => {})
}

export async function sweep() {
  try {
    const { blobs } = await list({ prefix: 'verity/', limit: 100 })
    const old = blobs.filter((b) => Date.now() - new Date(b.uploadedAt).getTime() > 120000).map((b) => b.url)
    if (old.length) await del(old)
  } catch {}
}
