import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root, isolated } from './engine.mjs'
import { Problem, requireThat } from './errors.mjs'

export const version = '0.1.12'
export const executable = join(root, '.build/blood-browser')
export const supported = process.platform === 'linux' && process.arch === 'x64'
export const binaryHash = 'd524402e482037fadcc42c19e8c83285f8bb3b5443ee7105deafb7d771e08c08'
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function verifiedBinary(file = executable) {
  const fix = 'Run ./flesh browser install to restore the pinned Blood Browser.'
  requireThat(existsSync(file), 'browser_missing', fix, 503)
  try {
    const stat = lstatSync(file)
    if (stat.isFile() && stat.size === 27577800) {
      const bytes = readFileSync(file)
      if (sha256(bytes) === binaryHash) return bytes
    }
  } catch { /* No local path or system error crosses the API. */ }
  throw new Problem('browser_integrity', 'Blood Browser could not be verified. ' + fix, 503)
}

export function prepareRenderer() {
  requireThat(process.env.FLESH_BROWSER !== 'off', 'browser_disabled',
    'Browsing is off. Restart without FLESH_BROWSER=off to read public pages.', 409)
  requireThat(supported && isolated && existsSync('/usr/bin/prlimit'), 'browser_sandbox',
    'Reading pages requires Linux x86-64, Bubblewrap and prlimit. Your local tools still work.', 503)
  return verifiedBinary()
}

// Feed the exact bytes we verified over fd 3. No URL, profile, host environment,
// helper tools, model credentials or network connection enter this namespace.
const libraries = ['/lib', '/lib64', '/usr/lib', '/usr/lib64'].filter(existsSync)
  .flatMap(path => ['--ro-bind', path, path])
const sandbox = ['--as=1073741824', '--cpu=6', '--core=0', '--fsize=33554432', '--', '/usr/bin/bwrap',
  '--unshare-all', '--unshare-user', '--disable-userns', '--new-session', '--die-with-parent',
  '--cap-drop', 'ALL', '--clearenv', ...libraries, '--dev', '/dev', '--size', '16777216',
  '--tmpfs', '/tmp', '--setenv', 'HOME', '/tmp', '--perms', '0500', '--ro-bind-data', '3', '/browser',
  '--ro-bind-data', '0', '/page.html', '--remount-ro', '/', '--chdir', '/', '--', '/browser',
  'text', 'file:///page.html', '--no-js', '--main-only', '--block', 'image,font,script,style,media',
  '--timeout', '4000', '--json']

export async function renderPage(bytes, html, signal) {
  signal.throwIfAborted()
  const output = await new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/prlimit', sandbox, { stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
      signal, killSignal: 'SIGKILL', timeout: 7000, cwd: '/', env: {} })
    const chunks = []
    let size = 0
    const fail = () => reject(signal.aborted ? signal.reason : new Problem('browser_render',
      'Blood Browser could not read this page. Check the sandbox with ./flesh doctor.', 502))
    child.on('error', fail)
    child.on('close', code => {
      if (code === 0 && size <= 2_097_152) resolve(Buffer.concat(chunks))
      else fail()
    })
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 2_097_152) child.kill('SIGKILL')
      else chunks.push(chunk)
    })
    // Closing either pipe early also terminates this single-use process.
    for (const pipe of [child.stdin, child.stdio[3], child.stdout]) {
      pipe.on('error', () => child.kill('SIGKILL'))
    }
    child.stdio[3].end(bytes)
    child.stdin.end(html)
  })
  signal.throwIfAborted()
  let page
  try { page = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output)) } catch { /* reject below */ }
  requireThat(page?.url === 'file:///page.html' && page.status === 200 && typeof page.content === 'string',
    'browser_output', 'Blood Browser returned an unreadable page.', 502)
  const plain = text => text.toWellFormed().replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
  const title = typeof page.title === 'string' ? plain(page.title).replace(/\s+/gu, ' ') : ''
  const body = plain(page.content)
  requireThat(body, 'browser_empty', 'No readable text. This page may need JavaScript or a sign-in.', 422)
  return { title: [...title].slice(0, 160).join(''), body }
}
