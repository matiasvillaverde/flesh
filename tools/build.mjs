import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { root, binary } from '../host/engine.mjs'
import { Problem } from '../host/errors.mjs'
import { installBrowser } from './browser.mjs'
import { supported, version as browserVersion } from '../host/renderer.mjs'

export async function build() {
  const cwd = join(root, 'engine')
  const compiler = process.env.BLOOD || 'blood'
  const run = (...args) => execFileSync(compiler, args, { cwd, stdio: 'inherit' })
  let version
  try { version = execFileSync(compiler, ['--version'], { cwd, encoding: 'utf8' }) }
  catch { throw new Problem('toolchain', 'Install Blood 0.0.23 or set BLOOD to its executable. See README.md.') }
  if (!/^blood 0\.0\.23\b/.test(version)) throw new Problem('toolchain', 'Use the tested Blood 0.0.23 toolchain.')
  mkdirSync(join(root, '.build'), { recursive: true, mode: 0o700 })
  const tmp = binary + '.' + process.pid
  run('check')
  run('test')
  run('test', '--engine', 'vm', '--seeds', '0:32')
  run('build', '-o', tmp)
  chmodSync(tmp, 0o700)
  renameSync(tmp, binary)
  await import('./stamp.mjs')
  if (supported && process.env.FLESH_BROWSER !== 'off') {
    try {
      await installBrowser()
      console.log('Verified Blood Browser ' + browserVersion)
    } catch (error) {
      if (error.code !== 'browser_install') throw error
      console.error(error.message + ' Local tools are ready. Retry with ./flesh browser install.')
    }
  }
}
