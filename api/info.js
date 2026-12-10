import { TAGS, LANGUAGES, SPEEDS, MAX_CHARS } from '../lib/config.js'

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.status(200).json({
    name: 'Verity-TTS',
    endpoints: {
      'POST /tts': 'JSON body: text, voice, language, speed, effects (all optional except text); responds with the mp3 file directly',
      'GET /tts?text=...': 'GET variant, also responds with the mp3 file directly',
      'POST /tts?json=1': 'responds with JSON containing a permanent mp3 url (no expiry)',
      'GET /f?id=': 'download the stored mp3, byte-identical to the original; no expiry'
    },
    voice: {
      default: 'verity',
      param: 'voice (or board): "verity", a 101soundboards board id, or a full https://www.101soundboards.com/tts/<id>-... url'
    },
    effects: {
      speed: '0.25 - 4 (0.8/1/1.2 rendered natively by the site, other values time-stretched)',
      pitch: 'semitones -24 - 24, or a curve like "0:0,1:-10,end:10" (same as pitch_curve)',
      pitch_curve: 'keyframes time:semitones[:ease], e.g. 0:0,1:-10,end:10 -> default at 0s, -10 at 1s, rising slowly to +10 at the end. Also JSON [[0,0],[1,-10],["end",10,"smooth"]]',
      tempo_curve: 'keyframes time:factor (0.25 - 4), changes speed over time without pitch',
      volume_curve: 'keyframes time:multiplier (0 - 10), e.g. 0:1,50%:0.2,end:1',
      ease: 'default easing between keys: linear, step, smooth, ease_in, ease_out (per key override as 3rd field)',
      time_format: 'seconds (1.5), 1500ms, 1.5s, percent (50%), start, end, end-1 (1 second before end)',
      cut: 'remove ranges, e.g. 1-2.5,end-1-end (or JSON [[1,2.5]])',
      keep: 'keep only these ranges, e.g. 0.5-3 or 0-1,2-end',
      formant: 'true = keep voice character when pitching (rubberband formant preservation)',
      tempo: '0.25 - 4 (alias rate), changes speed without pitch',
      volume: 'multiplier 0 - 10, or dB like "6dB"',
      gain_db: '-30 - 30',
      bass: 'dB -20 - 20', mid: 'dB -20 - 20', treble: 'dB -20 - 20',
      lowpass: 'Hz 200 - 20000', highpass: 'Hz 20 - 8000',
      echo: '0 - 1', echo_delay: 'ms 20 - 2000', reverb: '0 - 1', chorus: '0 - 1',
      tremolo: '0 - 1', vibrato: '0 - 1', distortion: '0 - 1',
      fade_in: 'seconds 0 - 10', fade_out: 'seconds 0 - 10', pad_start: 'seconds 0 - 10', pad_end: 'seconds 0 - 10',
      trim: 'true = cut leading/trailing silence', trim_db: '-90 - -10 (default -50)',
      normalize: 'true', reverse: 'true', mono: 'true', robot: 'true', telephone: 'true', whisper: 'true',
      sample_rate: '8000 - 48000', bitrate: 'kbps 32 - 320 (default 192)',
      af: 'raw ffmpeg audio filter chain (letters, digits, = : , . _ | / - space)'
    },
    retries: 'retries 0 - 5 (default 2): automatic retry with proxy rotation on transient errors',
    example: '/tts?text=Hello&voice=https://www.101soundboards.com/tts/721295-ollie-poppy-playtime-game-poppy-playtime-hifi-tts-text-to-speech&pitch=2&reverb=0.3&json=1',
    example_curve: '/tts?text=Hello%20world&pitch=0:0,1:-10,end:10&cut=end-0.2-end&json=1',
    storage: 'Firebase Realtime Database, brotli level 11 + basE91, SHA-256 verified on read',
    max_chars: MAX_CHARS,
    expression_tags: Object.fromEntries(Object.entries(TAGS).map(([k, v]) => [`[${k}]`, v])),
    speeds: SPEEDS,
    languages: LANGUAGES
  })
}
