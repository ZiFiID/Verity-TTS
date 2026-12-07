import { TAGS, LANGUAGES, SPEEDS, MAX_CHARS, TTL_SECONDS } from '../lib/config.js'

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.status(200).json({
    name: 'Verity-TTS',
    endpoints: {
      'POST /tts': 'body JSON: text, language (opsional), speed (opsional); balasan JSON berisi url mp4 sementara',
      'GET /tts?text=...': 'versi GET, tambah raw=1 untuk langsung menerima mp4',
      'GET /f?id&exp&sig': `unduh mp4, berlaku ${TTL_SECONDS} detik`
    },
    max_chars: MAX_CHARS,
    expression_tags: Object.fromEntries(Object.entries(TAGS).map(([k, v]) => [`[${k}]`, v])),
    speeds: SPEEDS,
    languages: LANGUAGES
  })
}
