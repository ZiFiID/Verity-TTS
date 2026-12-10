import { AsyncLocalStorage } from 'node:async_hooks'

export const DEFAULT_BOARD = 1546123
export const boardScope = globalThis.__verityBoard || (globalThis.__verityBoard = new AsyncLocalStorage())
const current = () => {
  const s = boardScope.getStore()
  return s && s.board ? s.board : DEFAULT_BOARD
}
export const BOARD_ID = { toString: () => String(current()), valueOf: () => current(), toJSON: () => current() }
export const SITE_ORIGIN = process.env.VERITY_ORIGIN || 'https://www.101soundboards.com'
export const BOARD_URL = `${SITE_ORIGIN}/tts/1546123-verity-minecraft-tts-text-to-speech`
export const TTL_SECONDS = 30
export const MAX_CHARS = 500

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0'

export const TAGS = {
  laugh: '😂',
  sigh: '😮‍💨',
  questioning: '❓',
  disapproval: '😒',
  agreement: '👍',
  surprised: '😮',
  shocked: '😲',
  amazed: '😱',
  startled: '😳',
  wondering: '🤔',
  curious: '😯',
  eager: '🙋',
  doubtful: '🤨'
}

export const LANGUAGES = {
  ar: 'Arabic', as: 'Assamese', ba: 'Bashkir', eu: 'Basque', be: 'Belarusian', bn: 'Bengali', brx: 'Bodo', bs: 'Bosnian',
  bg: 'Bulgarian', yue: 'Cantonese', ca: 'Catalan', ckb: 'Central Kurdish', zh: 'Chinese', hr: 'Croatian', cs: 'Czech',
  da: 'Danish', dgo: 'Dogri', nl: 'Dutch', mhr: 'Eastern Mari', en: 'English', eo: 'Esperanto', et: 'Estonian',
  fi: 'Finnish', fr: 'French', gl: 'Galician', lg: 'Ganda', ka: 'Georgian', de: 'German', el: 'Greek', he: 'Hebrew',
  hi: 'Hindi', hu: 'Hungarian', is: 'Icelandic', id: 'Indonesian', it: 'Italian', ja: 'Japanese', kbd: 'Kabardian',
  kab: 'Kabyle', kn: 'Kannada', ks: 'Kashmiri', kk: 'Kazakh', rw: 'Kinyarwanda', knn: 'Konkani', ko: 'Korean',
  lv: 'Latvian', lt: 'Lithuanian', mai: 'Maithili', ms: 'Malay', ml: 'Malayalam', mt: 'Maltese', mr: 'Marathi',
  mn: 'Mongolian', ary: 'Moroccan Arabic', ars: 'Najdi Arabic', npi: 'Nepali', no: 'Norwegian', ory: 'Odia',
  pa: 'Panjabi', fa: 'Persian', pl: 'Polish', pt: 'Portuguese', ru: 'Russian', sr: 'Serbian', sk: 'Slovak',
  sl: 'Slovenian', es: 'Spanish', arb: 'Standard Arabic', sw: 'Swahili', sv: 'Swedish', ta: 'Tamil', te: 'Telugu',
  th: 'Thai', tr: 'Turkish', ug: 'Uighur', uk: 'Ukrainian', ur: 'Urdu', uz: 'Uzbek', vi: 'Vietnamese', cy: 'Welsh'
}

export const SPEEDS = { slow: 0.8, normal: 1, fast: 1.2 }
