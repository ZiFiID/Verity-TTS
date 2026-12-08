import { spawn } from 'node:child_process'
import { copyFile, chmod, writeFile, readFile, rm, access } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import ffmpegStatic from 'ffmpeg-static'

async function ffmpegBin() {
  const target = '/tmp/ffmpeg'
  try {
    await access(target)
    return target
  } catch {}
  await copyFile(ffmpegStatic, target)
  await chmod(target, 0o755)
  return target
}

// Profil compact (default): suara mono AAC 40 kbps dan video hitam kecil, hasil beberapa kali lebih kecil.
// Profil hd: stereo AAC 128 kbps seperti sebelumnya.
export async function mp3ToMp4(mp3, { hd = false } = {}) {
  const bin = await ffmpegBin()
  const id = randomBytes(6).toString('hex')
  const input = `/tmp/${id}.mp3`
  const output = `/tmp/${id}.mp4`
  await writeFile(input, mp3)
  const video = hd ? ['-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=5'] : ['-f', 'lavfi', '-i', 'color=c=black:s=96x54:r=2']
  const audio = hd ? ['-c:a', 'aac', '-b:a', '128k'] : ['-c:a', 'aac', '-b:a', '40k', '-ac', '1', '-ar', '24000']
  const args = [
    '-y', ...video, '-i', input,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', ...(hd ? [] : ['-crf', '45', '-g', '60']),
    ...audio,
    '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
    '-shortest', '-movflags', '+faststart', output
  ]
  await new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-400)))))
  })
  const mp4 = await readFile(output)
  await rm(input, { force: true })
  await rm(output, { force: true })
  return mp4
}
