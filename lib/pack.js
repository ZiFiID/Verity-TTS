import { brotliCompressSync, brotliDecompressSync, constants as Z } from 'node:zlib'

// Kompres lossless: brotli kualitas 11 dengan jendela 16 MB, lalu dikodekan basE91 (overhead 23%, base64 33%).
// Alfabet 91 karakter ASCII tanpa tanda kutip dan backslash, jadi aman langsung di dalam JSON Firebase.
const ALPHA = (() => {
  const out = []
  for (let c = 33; c <= 126; c++) {
    if (c === 34 || c === 92 || c === 39) continue
    out.push(String.fromCharCode(c))
  }
  return out
})()
const REV = new Int16Array(128).fill(-1)
ALPHA.forEach((ch, i) => (REV[ch.charCodeAt(0)] = i))

export function enc91(buf) {
  let b = 0
  let n = 0
  const out = []
  for (let i = 0; i < buf.length; i++) {
    b |= buf[i] << n
    n += 8
    if (n > 13) {
      let v = b & 8191
      if (v > 88) {
        b >>>= 13
        n -= 13
      } else {
        v = b & 16383
        b >>>= 14
        n -= 14
      }
      out.push(ALPHA[v % 91], ALPHA[(v / 91) | 0])
    }
  }
  if (n) {
    out.push(ALPHA[b % 91])
    if (n > 7 || b > 90) out.push(ALPHA[(b / 91) | 0])
  }
  return out.join('')
}

export function dec91(str) {
  const out = []
  let v = -1
  let b = 0
  let n = 0
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    const d = code < 128 ? REV[code] : -1
    if (d < 0) throw new Error('bad_char')
    if (v < 0) {
      v = d
    } else {
      v += d * 91
      b |= v << n
      n += (v & 8191) > 88 ? 13 : 14
      do {
        out.push(b & 255)
        b >>>= 8
        n -= 8
      } while (n > 7)
      v = -1
    }
  }
  if (v > -1) out.push((b | (v << n)) & 255)
  return Buffer.from(out)
}

function brotli(buf, mode) {
  return brotliCompressSync(buf, {
    params: {
      [Z.BROTLI_PARAM_MODE]: mode,
      [Z.BROTLI_PARAM_QUALITY]: 11,
      [Z.BROTLI_PARAM_LGWIN]: 24,
      [Z.BROTLI_PARAM_SIZE_HINT]: buf.length
    }
  })
}

export function pack(buf) {
  let best = brotli(buf, Z.BROTLI_MODE_GENERIC)
  if (buf.length < 200000) {
    const alt = brotli(buf, Z.BROTLI_MODE_FONT)
    if (alt.length < best.length) best = alt
  }
  const useBr = best.length < buf.length
  const body = useBr ? best : buf
  return { mode: useBr ? 'b' : 'r', data: enc91(body), packed: body.length }
}

export function unpack(str, mode) {
  const raw = dec91(str)
  return mode === 'b' ? brotliDecompressSync(raw) : raw
}
