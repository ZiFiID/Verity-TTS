import { spawn } from 'node:child_process'
import { copyFile, chmod, writeFile, readFile, rm, access, rename } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import ffmpegStatic from 'ffmpeg-static'

async function ffmpegBin() {
  const target = '/tmp/ffmpeg'
  try {
    await access(target)
    return target
  } catch {}
  const staging = `${target}.${randomBytes(4).toString('hex')}`
  await copyFile(ffmpegStatic, staging)
  await chmod(staging, 0o755)
  await rename(staging, target)
  return target
}

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(err.slice(-400)))))
  })
}

async function audioHash(bin, file) {
  const { out } = await run(bin, ['-v', 'error', '-i', file, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-'])
  return out.trim()
}

async function audioSeconds(bin, file) {
  const { err } = await run(bin, ['-hide_banner', '-i', file, '-map', '0:a', '-c', 'copy', '-f', 'null', '-'])
  const found = [...err.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop()
  if (!found) throw new Error('unknown_duration')
  return Number(found[1]) * 3600 + Number(found[2]) * 60 + Number(found[3])
}

export async function mp3ToMp4(mp3) {
  const bin = await ffmpegBin()
  const id = randomBytes(6).toString('hex')
  const input = `/tmp/${id}.mp3`
  const output = `/tmp/${id}.mp4`
  try {
    await writeFile(input, mp3)
    const seconds = await audioSeconds(bin, input)
    await run(bin, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', `color=c=black:s=64x36:r=5:d=${seconds.toFixed(3)}`,
      '-i', input,
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'veryslow', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-crf', '51', '-g', '600',
      '-bsf:v', 'filter_units=remove_types=6',
      '-c:a', 'copy',
      '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact',
      '-movflags', '+faststart', output
    ])
    const [source, result] = await Promise.all([audioHash(bin, input), audioHash(bin, output)])
    if (source !== result) throw new Error('audio_mismatch')
    return await readFile(output)
  } finally {
    await Promise.all([rm(input, { force: true }), rm(output, { force: true })])
  }
}
