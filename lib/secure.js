import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

// Database Firebase ini terbuka, jadi sesi Cloudflare dan kredensial proxy disimpan terenkripsi (AES-256-GCM).
function key() {
  const secret = process.env.VERITY_SECRET || process.env.VERITY_ADMIN_KEY
  return secret ? createHash('sha256').update(`verity-vault:${secret}`).digest() : null
}

export function canSeal() {
  return Boolean(key())
}

export function seal(value) {
  const k = key()
  if (!k) throw new Error('no_secret')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', k, iv)
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')
}

export function unseal(text) {
  const k = key()
  if (!k) throw new Error('no_secret')
  const raw = Buffer.from(String(text), 'base64')
  const d = createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12))
  d.setAuthTag(raw.subarray(12, 28))
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'))
}
