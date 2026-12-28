import { lstatSync, readFileSync, mkdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { binaryHash, executable, sha256, supported, verifiedBinary, version } from '../host/renderer.mjs'
import { Problem, requireThat } from '../host/errors.mjs'

// Pin both the published Linux x64 archive and its decompressed executable.
const archiveHash = '8671c280575f8b568869f02c2dc51c84338bcbe4a8cd6ff359641ea9d3a6fd2c'
const asset = 'https://github.com/context-dot-dev/blood-browser/releases/download/v' + version + '/blood-browser-linux-x64.gz'
const limit = 16 * 1024 * 1024

async function archive() {
  const local = process.env.FLESH_BROWSER_ARCHIVE
  if (local) {
    const stat = lstatSync(local)
    if (!stat.isFile() || stat.size > limit) throw Error()
    return readFileSync(local)
  }
  const options = { signal: AbortSignal.timeout(60000), redirect: 'manual', credentials: 'omit' }
  let response = await fetch(asset, options)
  if (response.status === 302) {
    await response.body?.cancel()
    const to = new URL(response.headers.get('location'))
    if (to.origin !== 'https://release-assets.githubusercontent.com' || to.username || to.password) throw Error()
    response = await fetch(to, options)
  }
  if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Error()
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw Error()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function installBrowser() {
  requireThat(supported && process.env.FLESH_BROWSER !== 'off', 'browser_disabled',
    'Blood Browser requires Linux x86-64 and browsing enabled.')
  try { verifiedBinary(); return } catch { /* Missing or outdated tool. */ }
  let tmp
  try {
    const compressed = await archive()
    if (sha256(compressed) !== archiveHash) throw Error()
    const bytes = gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 })
    if (sha256(bytes) !== binaryHash) throw Error()
    mkdirSync(dirname(executable), { recursive: true, mode: 0o700 })
    const path = executable + '.' + process.pid
    writeFileSync(path, bytes, { mode: 0o700, flag: 'wx' })
    tmp = path
    renameSync(tmp, executable)
  } catch {
    if (tmp) { try { unlinkSync(tmp) } catch { /* No overwrite on retry. */ } }
    throw new Problem('browser_install',
      'Could not install verified Blood Browser ' + version + '. Check GitHub access or FLESH_BROWSER_ARCHIVE.')
  }
}
