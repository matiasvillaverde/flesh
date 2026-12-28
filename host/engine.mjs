import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Problem, requireThat } from './errors.mjs'

export const root = resolve(import.meta.dirname, '..')
export const binary = resolve(root, '.build/flesh-core')
const jail = '/usr/bin/bwrap'
export const isolated = process.platform === 'linux' && existsSync(jail)

export function sourceDigest() {
  const hash = createHash('sha256')
  const dir = resolve(root, 'engine')
  for (const name of readdirSync(dir).filter(n => n.endsWith('.blood')).sort()) {
    hash.update(name).update('\0').update(readFileSync(resolve(dir, name))).update('\0')
  }
  return hash.digest('hex')
}

export function checkBuild() {
  const file = binary + '.sha256'
  requireThat(existsSync(binary) && existsSync(file), 'missing_core',
    'Build the decision engine first with ./flesh build.', 503)
  const expected = sourceDigest() + ' ' + createHash('sha256').update(readFileSync(binary)).digest('hex')
  requireThat(expected === readFileSync(file, 'utf8').trim(), 'stale_core',
    'Engine sources or binary changed. Run ./flesh build.', 503)
  requireThat(core('version') === 'flesh/1', 'core_version', 'Rebuild the Blood engine.', 503)
}

// A fresh process receives a bounded value, no home, model tokens or database
// handles. Linux additionally restricts mounts, IPC and networking with Bubblewrap.
function invocation() {
  if (!isolated) return [binary, []]
  const mounts = ['/usr/lib', '/usr/lib64', '/lib', '/lib64'].filter(existsSync)
    .flatMap(p => ['--ro-bind', p, p])
  return [jail, ['--unshare-all', '--new-session', '--die-with-parent', '--cap-drop', 'ALL',
    '--clearenv', ...mounts, '--ro-bind', binary, '/flesh-core', '--chdir', '/', '--', '/flesh-core']]
}

export function core(op, fields = {}) {
  const { text = '', mode = 'offline', hint = '', now = Date.now(), rows = [] } = fields
  const tomorrow = new Date(now)
  tomorrow.setHours(24, 0, 0, 0)
  const input = JSON.stringify({ op, text, mode, hint, now, tonight: tomorrow.getTime(),
    rows: rows.map(({ id, kind, title, body, due, expires, updated, urgent }) =>
      ({ id, kind, title, body, due, expires, updated, urgent: !!urgent })) })
  requireThat(Buffer.byteLength(input) < 8 * 1024 * 1024, 'context_limit', 'Too much material for one pass.')
  const [cmd, args] = invocation()
  const p = spawnSync(cmd, args, { input, encoding: 'utf8', env: {}, cwd: '/',
    timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 })
  if (p.status === 0) {
    try { return JSON.parse(p.stdout) } catch { /* fail closed */ }
  }
  throw new Problem('decision_failed', 'The Blood engine did not finish. Check ./flesh doctor.', 503)
}

export function ranked(op, rows, text, now) {
  const index = new Map(rows.map(row => [row.id, row]))
  const result = []
  // Bound memory per process while preserving the ordered global top hits.
  for (let i = 0; i < rows.length; i += 32) {
    const chunk = rows.slice(i, i + 32)
    const picks = core(op, { rows: chunk, text, now })
    requireThat(Array.isArray(picks) && picks.length <= chunk.length, 'decision_failed', 'Invalid ranking.', 503)
    for (const pick of picks) {
      const row = index.get(pick.id)
      requireThat(row && !row.done && (!row.expires || now < row.expires) &&
        Number.isSafeInteger(pick.score) && Number.isSafeInteger(pick.tie) && typeof pick.why === 'string' &&
        Number.isSafeInteger(pick.anchor) && pick.anchor >= 0 && pick.anchor <= Buffer.byteLength(row.body.toLowerCase()),
        'decision_failed', 'Invalid entry in ranking.', 503)
      result.push({ ...row, score: pick.score, tie: pick.tie, why: pick.why, anchor: pick.anchor })
    }
  }
  return result.sort((a, b) => b.score - a.score || a.tie - b.tie || a.id.localeCompare(b.id))
}
