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
const BOOLS = ['normalize', 'trim', 'reverse', 'mono', 'robot', 'telephone', 'whisper', 'formant']
const RAW = /^[a-zA-Z0-9=:,._|/ -]{1,500}$/
const CURVES = { pitch_curve: [-24, 24], tempo_curve: [0.25, 4], volume_curve: [0, 10] }
const EASES = ['linear', 'step', 'smooth', 'ease_in', 'ease_out']
const T = '(?:start|end(?:-\\d+(?:\\.\\d+)?(?:ms|s)?)?|\\d+(?:\\.\\d+)?(?:ms|s|%)?)'
const T_RE = new RegExp(`^${T}$`, 'i')
const RANGE_RE = new RegExp(`^(${T})\\s*(?:-|~|\\.\\.|to)\\s*(${T})$`, 'i')
const MAX_KEYS = 200

function num(name, v, spec = SPEC[name]) {
  const n = Number(v)
  const [lo, hi] = spec
  if (!Number.isFinite(n) || n < lo || n > hi) throw new ApiError(400, 'fx_invalid', `${name} must be a number between ${lo} and ${hi}`)
  return Math.round(n * 1000) / 1000
}

function bool(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

function tspec(name, v) {
  const s = String(v).trim().toLowerCase()
  if (!T_RE.test(s)) throw new ApiError(400, 'fx_invalid', `${name}: invalid time "${v}" (use seconds like 1.5, 1500ms, 50%, start, end, end-1)`)
  return s
}

function maybeJson(v) {
  if (typeof v !== 'string') return v
  const s = v.trim()
  if (!/^[\[{]/.test(s)) return v
  try { return JSON.parse(s) } catch { throw new ApiError(400, 'fx_invalid', 'Invalid JSON in curve or range parameter') }
}

function parseCurve(name, v, spec, defEase) {
  v = maybeJson(v)
  let items = []
  if (Array.isArray(v)) {
    items = v.map((k) => Array.isArray(k) ? k : k && typeof k === 'object' ? [k.t ?? k.time ?? k.at, k.v ?? k.value ?? k.p ?? k.pitch ?? k.tempo ?? k.volume, k.ease ?? k.e] : String(k).split(/[:=]/))
  } else if (v && typeof v === 'object') {
    items = Object.entries(v).map(([t, x]) => [t, x])
  } else {
    items = String(v).split(/[,;\s]+/).filter(Boolean).map((e) => {
      const m = e.match(/^(.+?)[:=]([+-]?\d+(?:\.\d+)?)(?:[:=]([a-z_]+))?$/i)
      if (!m) throw new ApiError(400, 'fx_invalid', `${name}: invalid key "${e}" (format time:value or time:value:ease)`)
      return [m[1], m[2], m[3]]
    })
  }
  if (!items.length) throw new ApiError(400, 'fx_invalid', `${name} needs at least one key`)
  if (items.length > MAX_KEYS) throw new ApiError(400, 'fx_invalid', `${name}: maximum ${MAX_KEYS} keys`)
  return items.map(([t, x, e]) => {
    const ease = e === undefined || e === null || e === '' ? defEase : String(e).toLowerCase()
    if (!EASES.includes(ease)) throw new ApiError(400, 'fx_invalid', `${name}: ease must be one of ${EASES.join(', ')}`)
    return [tspec(name, t ?? ''), num(name, String(x ?? '').replace(/^\+/, ''), spec), ease]
  })
}

function parseRanges(name, v) {
  v = maybeJson(v)
  const list = Array.isArray(v) ? v : String(v).split(/[,;]+/).map((s) => s.trim()).filter(Boolean)
  if (list.length > MAX_KEYS) throw new ApiError(400, 'fx_invalid', `${name}: maximum ${MAX_KEYS} ranges`)
  const out = list.map((r) => {
    if (Array.isArray(r)) return [tspec(name, r[0]), tspec(name, r[1])]
    if (r && typeof r === 'object') return [tspec(name, r.from ?? r.start), tspec(name, r.to ?? r.end)]
    const m = String(r).trim().toLowerCase().match(RANGE_RE)
    if (!m) throw new ApiError(400, 'fx_invalid', `${name}: invalid range "${r}" (format from-to, e.g. 1-2.5, 50%-end, end-1-end)`)
    return [m[1], m[2]]
  })
  if (!out.length) throw new ApiError(400, 'fx_invalid', `${name} needs at least one range`)
  return out
}

export function parseFx(p) {
  const fx = {}
  p = { ...p }
  if (p.pitch !== undefined && /[:=]|^\s*[\[{]/.test(typeof p.pitch === 'string' ? p.pitch : '') || (p.pitch && typeof p.pitch === 'object')) {
    if (p.pitch_curve === undefined) p.pitch_curve = p.pitch
    delete p.pitch
  }
  if (p.volume !== undefined && /db$/i.test(String(p.volume))) {
    fx.gain_db = num('gain_db', String(p.volume).replace(/db$/i, ''))
  } else if (p.volume !== undefined && p.volume !== '') fx.volume = num('volume', p.volume)
  if (p.rate !== undefined && p.tempo === undefined) p.tempo = p.rate
  for (const k of Object.keys(SPEC)) {
    if (k === 'volume' || fx[k] !== undefined) continue
    if (p[k] !== undefined && p[k] !== '') fx[k] = num(k, p[k])
  }
  for (const k of BOOLS) if (p[k] !== undefined && bool(p[k])) fx[k] = true
  const ease = p.ease === undefined || p.ease === '' ? 'linear' : String(p.ease).toLowerCase()
  if (!EASES.includes(ease)) throw new ApiError(400, 'fx_invalid', `ease must be one of ${EASES.join(', ')}`)
  for (const k of Object.keys(CURVES)) {
    if (p[k] !== undefined && p[k] !== '') fx[k] = parseCurve(k, p[k], CURVES[k], ease)
  }
  if (p.cut !== undefined && p.cut !== '') fx.cut = parseRanges('cut', p.cut)
  if (p.keep !== undefined && p.keep !== '') fx.keep = parseRanges('keep', p.keep)
  if (p.af !== undefined && p.af !== '') {
    if (!RAW.test(String(p.af))) throw new ApiError(400, 'fx_invalid', 'af contains characters that are not allowed')
    fx.af = String(p.af)
  }
  if (fx.pitch === 0) delete fx.pitch
  if (fx.tempo === 1) delete fx.tempo
  if (fx.volume === 1) delete fx.volume
  if (fx.formant && !fx.pitch && !fx.pitch_curve) delete fx.formant
  return Object.keys(fx).length ? fx : null
}

function resolveT(s, dur) {
  if (s === 'start') return 0
  if (s === 'end') return dur
  let m = s.match(/^end-(\d+(?:\.\d+)?)(ms|s)?$/)
  if (m) return Math.max(0, dur - Number(m[1]) / (m[2] === 'ms' ? 1000 : 1))
  m = s.match(/^(\d+(?:\.\d+)?)(ms|s|%)?$/)
  const n = Number(m[1])
  const t = m[2] === 'ms' ? n / 1000 : m[2] === '%' ? (dur * n) / 100 : n
  return Math.min(Math.max(t, 0), dur)
}

function shape(e, x) {
  if (e === 'step') return 0
  if (e === 'smooth') return x * x * (3 - 2 * x)
  if (e === 'ease_in') return x * x
  if (e === 'ease_out') return 1 - (1 - x) * (1 - x)
  return x
}

function curveFn(keys, dur) {
  const k = keys.map(([t, v, e]) => [resolveT(t, dur), v, e]).sort((a, b) => a[0] - b[0])
  const fn = (t) => {
    if (t <= k[0][0]) return k[0][1]
    for (let i = 1; i < k.length; i++) {
      if (t < k[i][0]) {
        const [t0, v0] = k[i - 1]
        const [t1, v1, e] = k[i]
        const x = t1 > t0 ? (t - t0) / (t1 - t0) : 1
        return v0 + (v1 - v0) * shape(e, x)
      }
    }
    return k[k.length - 1][1]
  }
  return { fn, times: k.map((x) => x[0]) }
}

function samplePoints(curve, dur) {
  const step = Math.max(0.02, dur / 1500)
  const set = new Set()
  for (let t = 0; t <= dur + 1e-9; t += step) set.add(Math.round(t * 1000) / 1000)
  for (const t of curve.times) { set.add(Math.round(t * 1000) / 1000); set.add(Math.max(0, Math.round((t - 0.001) * 1000) / 1000)) }
  return [...set].filter((t) => t <= dur + 0.001).sort((a, b) => a - b)
}

function commands(target, prop, curve, dur, map) {
  const out = []
  let last = null
  for (const t of samplePoints(curve, dur)) {
    const v = map(curve.fn(t))
    if (last !== null && Math.abs(v - last) < 1e-4) continue
    out.push(`${t.toFixed(3)} ${target} ${prop} ${v.toFixed(5)}`)
    last = v
  }
  return out
}

export function needsPcm(fx) {
  return !!(fx && (fx.pitch_curve || fx.tempo_curve || fx.volume_curve || fx.cut || fx.keep))
}

function curveFilters(fx, dur) {
  const f = []
  const cmds = []
  const base = fx.pitch || 0
  const pc = fx.pitch_curve ? curveFn(fx.pitch_curve, dur) : null
  const tc = fx.tempo_curve ? curveFn(fx.tempo_curve, dur) : null
  const vc = fx.volume_curve ? curveFn(fx.volume_curve, dur) : null
  const ratio = (s) => Math.pow(2, Math.min(Math.max(s + base, -24), 24) / 12)
  if (pc || tc) {
    if (pc) cmds.push(...commands('rubberband@rb', 'pitch', pc, dur, ratio))
    if (tc) cmds.push(...commands('rubberband@rb', 'tempo', tc, dur, (x) => x))
  }
  if (vc) cmds.push(...commands('volume@vc', 'volume', vc, dur, (x) => x))
  cmds.sort((a, b) => parseFloat(a) - parseFloat(b))
  if (cmds.length) f.push(`asendcmd=c='${cmds.join(';')}'`)
  if (pc || tc) {
    const p0 = pc ? ratio(pc.fn(0)) : Math.pow(2, base / 12)
    const t0 = tc ? tc.fn(0) : 1
    f.push(`rubberband@rb=pitch=${p0.toFixed(5)}:tempo=${t0.toFixed(5)}:pitchq=consistency:transients=smooth:window=standard${fx.formant ? ':formant=preserved' : ''}`)
  }
  return { pre: f, volume: vc ? `volume@vc=volume=${vc.fn(0).toFixed(5)}` : null }
}

function atempo(f) {
  const out = []
  while (f > 2) { out.push('atempo=2'); f /= 2 }
  while (f < 0.5) { out.push('atempo=0.5'); f /= 0.5 }
  if (Math.abs(f - 1) > 0.0005) out.push(`atempo=${f.toFixed(5)}`)
  return out
}

export function buildFilters(fx, opts = {}) {
  const f = [`aresample=${SR}`]
  const cv = opts.dur !== undefined ? curveFilters(fx, opts.dur) : { pre: [], volume: null }
  const rb = cv.pre.some((x) => x.startsWith('rubberband'))
  if (!opts.pcm) {
    if (fx.trim) {
      const t = fx.trim_db ?? -50
      f.push(`silenceremove=start_periods=1:start_threshold=${t}dB`, 'areverse', `silenceremove=start_periods=1:start_threshold=${t}dB`, 'areverse')
    }
    if (fx.reverse) f.push('areverse')
  }
  f.push(...cv.pre)
  if (fx.pitch && !rb) {
    if (fx.formant) f.push(`rubberband=pitch=${Math.pow(2, fx.pitch / 12).toFixed(5)}:formant=preserved:pitchq=quality`)
    else {
      const r = Math.pow(2, fx.pitch / 12)
      f.push(`asetrate=${Math.round(SR * r)}`, `aresample=${SR}`, ...atempo(1 / r))
    }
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
  if (cv.volume) f.push(cv.volume)
  if (fx.volume !== undefined) f.push(`volume=${fx.volume}`)
  if (fx.gain_db) f.push(`volume=${fx.gain_db}dB`)
  if (fx.fade_in) f.push(`afade=t=in:d=${fx.fade_in}`)
  if (fx.fade_out) f.push('areverse', `afade=t=in:d=${fx.fade_out}`, 'areverse')
  if (fx.pad_start) f.push(`adelay=${Math.round(fx.pad_start * 1000)}:all=1`)
  if (fx.pad_end) f.push(`apad=pad_dur=${fx.pad_end}`)
  f.push('alimiter=limit=0.98:level=false')
  return f.join(',')
}

const BPS = SR * 4

function mergeRanges(list) {
  const r = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  const out = []
  for (const [a, b] of r) {
    if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b)
    else out.push([a, b])
  }
  return out
}

function splice(pcm, fx) {
  const dur = pcm.length / BPS
  let keep = fx.keep ? mergeRanges(fx.keep.map(([a, b]) => [resolveT(a, dur), resolveT(b, dur)])) : [[0, dur]]
  if (fx.cut) {
    for (const [ca, cb] of mergeRanges(fx.cut.map(([a, b]) => [resolveT(a, dur), resolveT(b, dur)]))) {
      keep = keep.flatMap(([a, b]) => (cb <= a || ca >= b ? [[a, b]] : [[a, ca], [cb, b]].filter(([x, y]) => y - x > 0.001)))
    }
  }
  if (!keep.length) throw new ApiError(400, 'fx_invalid', 'cut/keep removed the entire audio')
  if (keep.length === 1 && keep[0][0] === 0 && keep[0][1] === dur) return pcm
  const fade = Math.round(SR * 0.006)
  const parts = keep.map(([a, b]) => {
    const s = Math.floor(a * SR) * 4
    const e = Math.min(Math.floor(b * SR) * 4, pcm.length)
    const seg = Buffer.from(pcm.subarray(s, e))
    const n = seg.length / 4
    const fl = Math.min(fade, Math.floor(n / 2))
    for (let i = 0; i < fl; i++) {
      const g = i / fl
      for (const off of [i * 4, (n - 1 - i) * 4]) {
        seg.writeInt16LE(Math.round(seg.readInt16LE(off) * g), off)
        seg.writeInt16LE(Math.round(seg.readInt16LE(off + 2) * g), off + 2)
      }
    }
    return seg
  })
  return Buffer.concat(parts)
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

async function attempt(fn, attempts, fx) {
  let last
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof ApiError) throw e
      last = e
    }
  }
  throw new ApiError(fx.af ? 400 : 500, 'fx_failed', `Audio effects failed (${last && last.message})`)
}

function outArgs(fx) {
  return ['-ar', String(fx.sample_rate || SR), '-ac', fx.mono ? '1' : '2', '-c:a', 'libmp3lame', '-b:a', `${fx.bitrate || 192}k`, '-f', 'mp3', 'pipe:1']
}

export async function applyFx(mp3, fx, attempts = 2) {
  const head = ['-hide_banner', '-loglevel', 'error']
  if (!needsPcm(fx)) {
    const args = [...head, '-f', 'mp3', '-i', 'pipe:0', '-af', buildFilters(fx), ...outArgs(fx)]
    return attempt(() => run(mp3, args, 60000), attempts, fx)
  }
  const pre = [`aresample=${SR}`]
  if (fx.trim) {
    const t = fx.trim_db ?? -50
    pre.push(`silenceremove=start_periods=1:start_threshold=${t}dB`, 'areverse', `silenceremove=start_periods=1:start_threshold=${t}dB`, 'areverse')
  }
  if (fx.reverse) pre.push('areverse')
  const raw = await attempt(() => run(mp3, [...head, '-f', 'mp3', '-i', 'pipe:0', '-af', pre.join(','), '-ac', '2', '-ar', String(SR), '-f', 's16le', 'pipe:1'], 60000), attempts, fx)
  const pcm = splice(raw.subarray(0, raw.length - (raw.length % 4)), fx)
  const dur = pcm.length / BPS
  const args = [...head, '-f', 's16le', '-ar', String(SR), '-ac', '2', '-i', 'pipe:0', '-af', buildFilters(fx, { pcm: true, dur }), ...outArgs(fx)]
  return attempt(() => run(pcm, args, 90000), attempts, fx)
}
