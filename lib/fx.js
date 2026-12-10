import { spawn } from 'node:child_process'
import ffmpegPath from 'ffmpeg-static'
import { ApiError } from './text.js'

const SR = 44100

const SPEC = {
  pitch: [-24, 24],
  tempo: [0.25, 4],
  volume: [0, 10],
  gain_db: [-30, 30],
  bass: [-20, 20],
  treble: [-20, 20],
  mid: [-20, 20],
  lowpass: [200, 20000],
  highpass: [20, 8000],
  echo: [0, 1],
  echo_delay: [20, 2000],
  reverb: [0, 1],
  chorus: [0, 1],
  tremolo: [0, 1],
  vibrato: [0, 1],
  distortion: [0, 1],
  fade_in: [0, 10],
  fade_out: [0, 10],
  pad_start: [0, 10],
  pad_end: [0, 10],
  sample_rate: [8000, 48000],
  bitrate: [32, 320],
  trim_db: [-90, -10]
}
const BOOLS = ['normalize', 'trim', 'reverse', 'mono', 'robot', 'telephone', 'whisper']
const RAW = /^[a-zA-Z0-9=:,._|/ -]{1,500}$/

function num(name, v) {
  const n = Number(v)
  const [lo, hi] = SPEC[name]
  if (!Number.isFinite(n) || n < lo || n > hi) throw new ApiError(400, 'fx_invalid', `${name} must be a number between ${lo} and ${hi}`)
  return Math.round(n * 1000) / 1000
}

function bool(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

export function parseFx(p) {
  const fx = {}
  if (p.volume !== undefined && /db$/i.test(String(p.volume))) {
    fx.gain_db = num('gain_db', String(p.volume).replace(/db$/i, ''))
  } else if (p.volume !== undefined && p.volume !== '') fx.volume = num('volume', p.volume)
  if (p.rate !== undefined && p.tempo === undefined) p = { ...p, tempo: p.rate }
  for (const k of Object.keys(SPEC)) {
    if (k === 'volume' || fx[k] !== undefined) continue
    if (p[k] !== undefined && p[k] !== '') fx[k] = num(k, p[k])
  }
  for (const k of BOOLS) if (p[k] !== undefined && bool(p[k])) fx[k] = true
  if (p.af !== undefined && p.af !== '') {
    if (!RAW.test(String(p.af))) throw new ApiError(400, 'fx_invalid', 'af contains characters that are not allowed')
    fx.af = String(p.af)
  }
  if (fx.pitch === 0) delete fx.pitch
  if (fx.tempo === 1) delete fx.tempo
  if (fx.volume === 1) delete fx.volume
  return Object.keys(fx).length ? fx : null
}

function atempo(f) {
  const out = []
  while (f > 2) { out.push('atempo=2'); f /= 2 }
  while (f < 0.5) { out.push('atempo=0.5'); f /= 0.5 }
  if (Math.abs(f - 1) > 0.0005) out.push(`atempo=${f.toFixed(5)}`)
  return out
}

export function buildFilters(fx) {
  const f = [`aresample=${SR}`]
  if (fx.trim) {
    const t = fx.trim_db ?? -50
    f.push(`silenceremove=start_periods=1:start_threshold=${t}dB`, 'areverse', `silenceremove=start_periods=1:start_threshold=${t}dB`, 'areverse')
  }
  if (fx.reverse) f.push('areverse')
  if (fx.pitch) {
    const r = Math.pow(2, fx.pitch / 12)
    f.push(`asetrate=${Math.round(SR * r)}`, `aresample=${SR}`, ...atempo(1 / r))
  }
  if (fx.tempo) f.push(...atempo(fx.tempo))
  if (fx.highpass) f.push(`highpass=f=${fx.highpass}`)
  if (fx.lowpass) f.push(`lowpass=f=${fx.lowpass}`)
  if (fx.telephone) f.push('highpass=f=300', 'lowpass=f=3400')
  if (fx.bass) f.push(`bass=g=${fx.bass}`)
  if (fx.mid) f.push(`equalizer=f=1000:t=q:w=1:g=${fx.mid}`)
  if (fx.treble) f.push(`treble=g=${fx.treble}`)
  if (fx.robot) f.push("afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75")
  if (fx.whisper) f.push("afftfilt=real='hypot(re,im)*cos((random(0)*2-1)*2*3.14)':imag='hypot(re,im)*sin((random(1)*2-1)*2*3.14)':win_size=128:overlap=0.8")
  if (fx.distortion) f.push(`acrusher=bits=${Math.max(2, Math.round(16 - fx.distortion * 13))}:mix=${Math.min(1, 0.3 + fx.distortion * 0.7).toFixed(2)}:mode=log`)
  if (fx.chorus) f.push(`chorus=0.6:0.9:50|60:0.4|0.32:0.25|0.4:2|1.3`.replace('0.4|0.32', `${(0.2 + fx.chorus * 0.4).toFixed(2)}|${(0.15 + fx.chorus * 0.35).toFixed(2)}`))
  if (fx.tremolo) f.push(`tremolo=f=6:d=${Math.max(0.05, fx.tremolo).toFixed(2)}`)
  if (fx.vibrato) f.push(`vibrato=f=6:d=${Math.max(0.05, fx.vibrato).toFixed(2)}`)
  if (fx.echo) {
    const d = fx.echo_delay || 300
    f.push(`aecho=0.8:0.88:${d}|${d * 2}:${(fx.echo * 0.6).toFixed(2)}|${(fx.echo * 0.3).toFixed(2)}`)
  }
  if (fx.reverb) {
    const a = fx.reverb
    f.push(`aecho=0.8:0.9:40|67|103|151:${(a * 0.5).toFixed(2)}|${(a * 0.4).toFixed(2)}|${(a * 0.3).toFixed(2)}|${(a * 0.2).toFixed(2)}`)
  }
  if (fx.af) f.push(fx.af)
  if (fx.normalize) f.push('dynaudnorm=f=150:g=15')
  if (fx.volume !== undefined) f.push(`volume=${fx.volume}`)
  if (fx.gain_db) f.push(`volume=${fx.gain_db}dB`)
  if (fx.fade_in) f.push(`afade=t=in:d=${fx.fade_in}`)
  if (fx.fade_out) f.push('areverse', `afade=t=in:d=${fx.fade_out}`, 'areverse')
  if (fx.pad_start) f.push(`adelay=${Math.round(fx.pad_start * 1000)}:all=1`)
  if (fx.pad_end) f.push(`apad=pad_dur=${fx.pad_end}`)
  f.push('alimiter=limit=0.98:level=false')
  return f.join(',')
}

function run(input, args, ms) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    let err = ''
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('ffmpeg timeout')) }, ms)
    p.stdout.on('data', (d) => out.push(d))
    p.stderr.on('data', (d) => { err = (err + d).slice(-1500) })
    p.on('error', (e) => { clearTimeout(timer); reject(e) })
    p.on('close', (code) => {
      clearTimeout(timer)
      const buf = Buffer.concat(out)
      if (code === 0 && buf.length > 200) resolve(buf)
      else reject(new Error(`ffmpeg exit ${code}: ${err.split('\n').filter(Boolean).slice(-3).join(' | ')}`))
    })
    p.stdin.on('error', () => {})
    p.stdin.end(input)
  })
}

export async function applyFx(mp3, fx, attempts = 2) {
  const args = ['-hide_banner', '-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0', '-af', buildFilters(fx), '-ar', String(fx.sample_rate || SR), '-ac', fx.mono ? '1' : '2', '-c:a', 'libmp3lame', '-b:a', `${fx.bitrate || 192}k`, '-f', 'mp3', 'pipe:1']
  let last
  for (let i = 0; i < attempts; i++) {
    try {
      return await run(mp3, args, 60000)
    } catch (e) {
      last = e
    }
  }
  throw new ApiError(fx.af ? 400 : 500, 'fx_failed', `Audio effects failed (${last && last.message})`)
}
