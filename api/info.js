import { TAGS, LANGUAGES, SPEEDS, MAX_CHARS, TTL_SECONDS } from '../lib/config.js'

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.status(200).json({
    name: 'Verity-TTS',
    endpoints: {
      'POST /tts': 'JSON body: text, language (optional), speed (optional); responds with the mp4 file directly',
      'GET /tts?text=...': 'GET variant, also responds with the mp4 file directly',
      'POST /tts?json=1': `responds with JSON containing a temporary mp4 url, valid for ${TTL_SECONDS} seconds`,
      'GET /f?id&exp&sig': `download the temporary mp4, valid for ${TTL_SECONDS} seconds`
    },
    max_chars: MAX_CHARS,
    expression_tags: Object.fromEntries(Object.entries(TAGS).map(([k, v]) => [`[${k}]`, v])),
    speeds: SPEEDS,
    languages: LANGUAGES
  })
}
