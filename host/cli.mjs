import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { Store, defaultHome } from './store.mjs'
import { modelSettings } from './models.mjs'
import { ChatGPT } from './chatgpt.mjs'
import { Assistant, examples } from './app.mjs'
import { root, binary, checkBuild, isolated } from './engine.mjs'
import { serve } from './server.mjs'
import { seed } from './demo.mjs'
import { requireThat, problem } from './errors.mjs'
import { build } from '../tools/build.mjs'
import { BloodBrowser } from './browser.mjs'
import { installBrowser } from '../tools/browser.mjs'

process.umask(0o077)
const args = process.argv.slice(2)
const command = args.shift() || 'serve'
const usage = `Flesh · a private daybook and assistant

  ./flesh demo                 Run with temporary examples, removed on exit
  ./flesh [serve]              Open a private local dashboard
  ./flesh today                Show open tasks in priority order
  ./flesh ask 'Find ferry'     One request, JSON output. Use - for private stdin
  ./flesh browse URL           Read one public HTTPS page with Blood Browser
  ./flesh browse --local URL 'Question'   Ask your local model about that page
  ./flesh browser install      Install or verify the pinned browser
  ./flesh ask --local -        Use your installed local model
  ./flesh ask --local --context -   Include relevant local entries
  ./flesh ask --local --source ID VERSION -   Include one chosen entry
  ./flesh reviews              List pending local proposals
  ./flesh approve ID DIGEST    Apply exactly the displayed proposal
  ./flesh discard ID DIGEST    Discard a pending proposal
  ./flesh doctor               Check the engine, sandboxed browser and model configuration
  ./flesh build                Compile and test Blood 0.0.23 and prepare Blood Browser
  ./flesh check [--full]       Test the native engine, host and optional browser

${examples.map(([k, v]) => '  ' + k.padEnd(15) + v).join('\n')}

Public page reads contact the named site. Use FLESH_BROWSER=off to disable them.
ChatGPT requires browser sign-in and per-request review. No external delivery.
Set FLESH_HOME to a private absolute directory. See README.md for model settings.`

const emit = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n')
function valid(ok) { requireThat(ok, 'usage', 'Check ./flesh help for accepted arguments.') }
async function readPrompt() {
  if (process.stdin.isTTY) {
    const io = createInterface({ input: process.stdin, output: process.stderr })
    try { return await io.question('Ask Flesh › ') } finally { io.close() }
  }
  process.stdin.setEncoding('utf8')
  let text = ''
  for await (const part of process.stdin) {
    text += part
    requireThat(text.length <= 12000, 'too_long', 'Use a shorter request.')
  }
  return text
}

async function main() {
  if (['--help', '-h', 'help'].includes(command)) return console.log(usage)
  if (command === 'build') { valid(!args.length); await build(); checkBuild(); return }
  const browser = new BloodBrowser()
  if (command === 'browser') {
    valid(args.length === 1 && args[0] === 'install')
    await installBrowser()
    const result = await browser.check()
    emit(result)
    if (!result.ready) process.exitCode = 1
    return
  }
  if (command === 'check') {
    valid(!args.length || args.length === 1 && args[0] === '--full')
    if (!existsSync(binary)) await build()
    checkBuild()
    execFileSync(process.execPath, ['--test', '--test-reporter=spec', 'tests/*.test.mjs'],
      { cwd: root, stdio: 'inherit' })
    if (args[0]) execFileSync(process.execPath, ['tests/browser.mjs'], { cwd: root, stdio: 'inherit' })
    return
  }
  checkBuild()
  const settings = modelSettings()
  if (command === 'doctor') {
    return emit({ engine: 'flesh/1', sandbox: isolated ? 'bubblewrap' : 'process only',
      node: process.version, tools:{ browse:await browser.check() }, settings, chatgpt: 'browser sign-in required' })
  }
  valid(['serve', 'demo', 'today', 'ask', 'browse', 'reviews', 'approve', 'discard'].includes(command))
  const demo = command === 'demo'
  const home = demo ? mkdtempSync(join(tmpdir(), 'flesh-demo-')) : defaultHome()
  let store
  try {
    store = new Store(home)
    if (demo) seed(store)
    const cloud = new ChatGPT(store)
    const app = new Assistant(store, settings, cloud, demo, browser)
    if (demo || command === 'serve') {
      valid(!args.length)
      await browser.check()
      const port = Number(process.env.FLESH_PORT || 0)
      valid(Number.isInteger(port) && (port === 0 || port >= 1024 && port <= 65535))
      const ui = await serve({ app, store, cloud, demo, port })
      console.log(`Flesh${demo ? ' · disposable demo' : ''}\nOpen ${ui.url}\nKeep this link private. Press Ctrl+C to stop.`)
      await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')])
      await ui.close()
      return
    }
    if (command === 'reviews') { valid(!args.length); return emit(store.reviews()) }
    if (command === 'approve' || command === 'discard') {
      valid(args.length === 2)
      return emit(store.resolve({ id: args[0], digest: args[1], accept: command === 'approve' }))
    }
    if (command === 'today') valid(!args.length)
    const model = args[0] === '--local'
    if (model) args.shift()
    const context = args[0] === '--context'
    if (context) args.shift()
    let selected
    if (args[0] === '--source') {
      valid(model && !context && args.length >= 3)
      args.shift()
      selected = { id: args.shift(), version: Number(args.shift()) }
    }
    valid(!args[0]?.startsWith('--') && (args[0] !== '-' || args.length === 1))
    const text = command === 'today' ? 'today' : (!args.length || args[0] === '-' ? await readPrompt() : args.join(' '))
    const controller = new AbortController()
    process.once('SIGINT', () => controller.abort())
    const result = await app.ask({ text:command === 'browse' ? '/browse ' + text.trim() : text,
      mode: model ? 'local' : 'offline', context, selected },
      controller.signal, () => {})
    emit(result)
    if (result.type === 'blocked') process.exitCode = 2
  } finally {
    store?.close()
    if (demo) rmSync(home, { recursive: true })
  }
}

try { await main() } catch (e) {
  const err = problem(e)
  if (command === 'check' && e.status) console.error('Flesh checks failed.')
  else console.error(JSON.stringify({ error: err.code, message: err.message }))
  process.exitCode = 1
}
