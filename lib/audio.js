import { createHash } from 'node:crypto'
import { fbGet, fbPut } from './fb.js'
import { pack, unpack } from './pack.js'
import { ApiError } from './text.js'
import { DEFAULT_BOARD as BOARD_ID } from './config.js'

export function audioKey(text, language, speed, board) {
  const base = [text, language, speed, 'mp3']
  if (board && board !== BOARD_ID) base.push(board)
  return createHash('sha256').update(JSON.stringify(base)).digest('hex').slice(0, 32)
}

export function fxKey(key, fx) {
  return createHash('sha256').update(`fx:${key}:${JSON.stringify(fx)}`).digest('hex').slice(0, 32)
}

export function jobKey(phraseId) {
  return createHash('sha256').update(`job:${phraseId}`).digest('hex').slice(0, 32)
}

function fingerprint(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 32)
}

export async function saveAudio(key, mp3, meta) {
  const p = pack(mp3)
  const record = { z: p.data, m: p.mode, n: mp3.length, h: fingerprint(mp3), c: Date.now(), f: 'mp3', ...(meta || {}) }
  await fbPut(`tts/${key}`, record)
  return { raw: mp3.length, packed: p.packed, stored: p.data.length }
}

export async function loadAudio(key) {
  const record = await fbGet(`tts/${key}`)
  if (!record || typeof record.z !== 'string') return null
  const buf = unpack(record.z, record.m)
  if (buf.length !== record.n || fingerprint(buf) !== record.h) throw new ApiError(500, 'corrupt_data', 'Stored audio failed the integrity check')
  return { buf, record }
}
