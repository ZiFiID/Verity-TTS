import { createHash } from 'node:crypto'
import { fbGet, fbPut } from './fb.js'
import { pack, unpack } from './pack.js'
import { ApiError } from './text.js'

// Hasil TTS disimpan permanen di Firebase (path tts/<id>), terkompresi, dan dicek SHA-256 saat dibaca.
export function audioKey(text, language, speed, hd) {
  const parts = hd ? [text, language, speed, 'hd'] : [text, language, speed]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
}

export function jobKey(phraseId) {
  return createHash('sha256').update(`job:${phraseId}`).digest('hex').slice(0, 32)
}

function fingerprint(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 32)
}

export async function saveAudio(key, mp4, meta) {
  const p = pack(mp4)
  const record = { z: p.data, m: p.mode, n: mp4.length, h: fingerprint(mp4), c: Date.now(), f: 'mp4', ...(meta || {}) }
  await fbPut(`tts/${key}`, record)
  return { raw: mp4.length, packed: p.packed, stored: p.data.length }
}

export async function loadAudio(key) {
  const record = await fbGet(`tts/${key}`)
  if (!record || typeof record.z !== 'string') return null
  const buf = unpack(record.z, record.m)
  if (buf.length !== record.n || fingerprint(buf) !== record.h) throw new ApiError(500, 'corrupt_data', 'Stored audio failed the integrity check')
  return { buf, record }
}
