import { DEFAULT_BOARD as BOARD_ID, BOARD_URL } from './config.js'
import { ApiError } from './text.js'

const ALIASES = { verity: BOARD_ID, default: BOARD_ID }

export function parseVoice(input) {
  const v = input === undefined || input === null ? '' : String(input).trim()
  if (!v || ALIASES[v.toLowerCase()]) return { id: BOARD_ID, url: BOARD_URL, name: 'verity', custom: false }
  if (/^\d{1,10}$/.test(v)) {
    const id = Number(v)
    return { id, url: `https://www.101soundboards.com/tts/${id}`, name: `voice-${id}`, custom: id !== BOARD_ID }
  }
  const m = v.match(/^(?:https?:\/\/)?(?:www\.)?101soundboards\.com\/(?:tts|boards)\/(\d{1,10})(?:-([a-z0-9-]+))?/i)
  if (!m) throw new ApiError(400, 'voice_invalid', 'voice must be "verity", a board id, or a 101soundboards.com/tts/<id>-... url')
  const id = Number(m[1])
  const slug = (m[2] || `voice-${id}`).replace(/-?(tts-)?text-to-speech$/i, '').replace(/-tts$/i, '').slice(0, 60) || `voice-${id}`
  return { id, url: `https://www.101soundboards.com/tts/${id}${m[2] ? `-${m[2]}` : ''}`, name: id === BOARD_ID ? 'verity' : slug, custom: id !== BOARD_ID }
}
