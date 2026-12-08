import { TAGS, LANGUAGES, SPEEDS, MAX_CHARS } from '../lib/config.js'

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.status(200).json({
    name: 'Verity-TTS',
    endpoints: {
      'POST /tts': 'JSON body: text, language (optional), speed (optional); responds with the mp4 file directly',
      'GET /tts?text=...': 'GET variant, also responds with the mp4 file directly',
      'POST /tts?json=1': 'responds with JSON containing a permanent mp4 url (no expiry)',
      'GET /f?id=': 'download the stored mp4, byte-identical to the original; no expiry'
    },
    storage: 'Firebase Realtime Database, brotli level 11 + basE91, SHA-256 verified on read',
    max_chars: MAX_CHARS,
    expression_tags: Object.fromEntries(Object.entries(TAGS).map(([k, v]) => [`[${k}]`, v])),
    speeds: SPEEDS,
    languages: LANGUAGES
  })
}
