// Chromium's debugging pipe stays private to this process. No network debugger,
// logged-in profile, browser extension, external site or driver download.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

export async function chromium() {
  const home = mkdtempSync(join(tmpdir(), 'flesh-browser-'))
  const child = spawn(process.env.CHROMIUM || 'chromium', [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-sync', '--disable-extensions', '--disable-component-update', '--disable-breakpad',
    '--disable-gpu', '--disable-dev-shm-usage', '--disable-default-apps', '--password-store=basic',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-pipe',
    '--user-data-dir=' + join(home, 'profile'), 'about:blank'
  ], { env: { HOME: home, PATH: process.env.PATH, LANG:'en_US.UTF-8', TZ:'Europe/Berlin' },
    stdio:['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const pending = new Map(), exceptions = []
  let raw = '', seq = 0, sessionId
  child.stdio[4].setEncoding('utf8')
  child.stdio[4].on('data', chunk => {
    const split = (raw + chunk).split('\0')
    raw = split.pop()
    for (const msg of split) {
      const item = JSON.parse(msg)
      if (item.method === 'Runtime.exceptionThrown') {
        const { text, exception, lineNumber } = item.params.exceptionDetails
        exceptions.push([text, exception?.description, lineNumber])
      }
      pending.get(item.id)?.(item)
    }
  })
  const stop = () => {
    for (const fn of pending.values()) fn({ error: { message:'Chromium exited unexpectedly. Check CHROMIUM.' } })
  }
  child.on('exit', stop)
  child.on('error', stop)
  const call = (method, params = {}) => new Promise((ok, fail) => {
    if (child.exitCode !== null) return fail(Error('Chromium unavailable. Check CHROMIUM.'))
    const id = ++seq
    const timeout = setTimeout(() => { pending.delete(id); fail(Error('Timeout ' + method)) }, 12000)
    pending.set(id, item => {
      pending.delete(id)
      clearTimeout(timeout)
      if (item.error) fail(Error(item.error.message))
      else ok(item.result)
    })
    child.stdio[3].write(JSON.stringify({ id, sessionId, method, params }) + '\0')
  })
  const ev = async expression => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const wait = async (expression, limit = 5500) => {
    const start = Date.now()
    while (!(await ev(expression))) {
      if (Date.now() - start > limit) throw Error(`Timed out: ${expression}; ${JSON.stringify(exceptions)}`)
      await delay(50)
    }
  }
  async function close() {
    if (child.exitCode === null && child.pid) {
      const closing = once(child, 'exit')
      const timer = setTimeout(() => child.kill('SIGTERM'), 2000)
      await call('Browser.close').catch(() => {})
      await closing
      clearTimeout(timer)
    }
    rmSync(home, { recursive:true, maxRetries:3 })
  }
  try {
    const { targetId } = await call('Target.createTarget', { url:'about:blank' })
    sessionId = (await call('Target.attachToTarget', { targetId, flatten:true })).sessionId
    await call('Runtime.enable')
    await call('Page.enable')
  } catch (e) { await close(); throw e }
  return {
    call, ev, wait, close, exceptions,
    async size(width, height, mobile = false) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor:1, mobile })
      await call('Emulation.setTouchEmulationEnabled', { enabled:mobile })
      await delay(75)
    },
    async key(key, code, modifiers = 0) {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await call('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode:code, modifiers })
      }
    },
    async click(query, touch = false) {
      const el = `document.querySelector(${JSON.stringify(query)})`
      await wait(`${el} && ${el}.checkVisibility()`)
      await ev(`${el}.scrollIntoView({block:'center'})`)
      await ev('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
      const { x, y, hit } = await ev(`(()=>{
        const e=${el},r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2
        return {x,y,hit:e.contains(document.elementFromPoint(x,y))}
      })()`)
      if (!hit) throw Error('Obscured target ' + query)
      if (touch) {
        await call('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{ x, y }]})
        await call('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]})
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await call('Input.dispatchMouseEvent', { type, x, y, button:'left', clickCount:1 })
        }
      }
    },
    async capture(name, full = false) {
      const out = process.env.FLESH_SCREENSHOTS
      if (!out) return
      mkdirSync(out, { recursive:true, mode:0o700 })
      await ev('document.fonts.ready.then(()=>true)')
      const clip = full ? { ...(await call('Page.getLayoutMetrics')).cssContentSize, scale:1 } : undefined
      const { data } = await call('Page.captureScreenshot', { format:'png', captureBeyondViewport:full, clip })
      writeFileSync(join(out, name + '.png'), Buffer.from(data, 'base64'), { mode:0o600 })
    }
  }
}
