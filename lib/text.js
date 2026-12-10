import { TAGS, LANGUAGES, SPEEDS, MAX_CHARS } from './config.js'

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function normalizeText(input) {
  if (typeof input !== 'string' || !input.trim()) throw new ApiError(400, 'text_required', 'Field text is required')
  const out = input
    .replace(/[\[{<(*:]\s*([a-z]+)\s*[\]}>)*:]/gi, (m, k) => (TAGS[k.toLowerCase()] ? ` ${TAGS[k.toLowerCase()]} ` : m))
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  if (out.length > MAX_CHARS) throw new ApiError(400, 'text_too_long', `Maximum ${MAX_CHARS} characters`)
  return out
}

export function normalizeLanguage(value) {
  if (value === undefined || value === null || value === '' || value === 'auto') return null
  const v = String(value).toLowerCase()
  if (LANGUAGES[v]) return v
  const hit = Object.entries(LANGUAGES).find(([, name]) => name.toLowerCase() === v)
  if (hit) return hit[0]
  throw new ApiError(400, 'language_invalid', 'Unknown language, see GET /')
}

export function normalizeSpeed(value) {
  if (value === undefined || value === null || value === '') return 1
  if (typeof value === 'string' && SPEEDS[value.toLowerCase()]) return SPEEDS[value.toLowerCase()]
  const n = Number(value)
  if (Number.isFinite(n) && n >= 0.25 && n <= 4) return Math.round(n * 1000) / 1000
  throw new ApiError(400, 'speed_invalid', 'speed must be between 0.25 and 4 or slow, normal, fast')
}
