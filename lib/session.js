import { fbGet, fbPut } from './fb.js'
import { seal, unseal, canSeal } from './secure.js'

const PATH = 'verity/session'
const WARM = 'verity/warm'

async function read(path) {
  if (!canSeal()) return null
  try {
    const row = await fbGet(path)
    return row && row.v ? unseal(row.v) : null
  } catch {
    return null
  }
}

async function write(path, data) {
  if (!canSeal()) return false
  try {
    await fbPut(path, { v: seal(data), at: Date.now() })
    return true
  } catch {
    return false
  }
}

export const loadSession = () => read(PATH)
export const saveSession = (data) => write(PATH, data)
export const loadWarm = () => read(WARM)
export const saveWarm = (data) => write(WARM, data)
