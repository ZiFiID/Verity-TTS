import { fbGet, fbPut } from './fb.js'
import { seal, unseal, canSeal } from './secure.js'

const PATH = 'verity/session'

export async function loadSession() {
  if (!canSeal()) return null
  try {
    const row = await fbGet(PATH)
    return row && row.v ? unseal(row.v) : null
  } catch {
    return null
  }
}

export async function saveSession(data) {
  if (!canSeal()) return false
  try {
    await fbPut(PATH, { v: seal(data), at: Date.now() })
    return true
  } catch {
    return false
  }
}
