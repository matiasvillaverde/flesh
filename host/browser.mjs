import { prepareRenderer, renderPage, version } from './renderer.mjs'
import { fetchPage } from './public-page.mjs'
import { problem, requireThat } from './errors.mjs'

export const tool = Object.freeze({ name:'Blood Browser', version, command:'/browse',
  description:'Read one public HTTPS page. No cookies, scripts, redirects or sign-ins.' })

export class BloodBrowser {
  #load
  #status
  #tested = false
  constructor(load = fetchPage) { this.#load = load }

  status() {
    if (!this.#status) {
      try { prepareRenderer(); this.#status = { ...tool, ready:true } }
      catch (error) { this.#unavailable(error) }
    }
    return this.#status
  }

  #unavailable(error) {
    const { code, message } = problem(error)
    this.#status = { ...tool, ready:false, code, message }
  }

  async #prepare(signal) {
    signal.throwIfAborted()
    try {
      const bytes = prepareRenderer()
      if (!this.#tested) {
        const probe = await renderPage(bytes, '<main>Ready</main>', signal)
        requireThat(probe.body === 'Ready', 'browser_render', 'Blood Browser failed its local rendering check.', 503)
        this.#tested = true
      }
      this.#status = { ...tool, ready:true }
      return bytes
    } catch (error) {
      signal.throwIfAborted()
      this.#unavailable(error)
      throw error
    }
  }

  async check() {
    try { await this.#prepare(new AbortController().signal) } catch { /* Report the actionable status. */ }
    return this.#status
  }

  async read(url, signal) {
    // Even CLI reads check the sandbox before making the first public request.
    const bytes = await this.#prepare(signal)
    signal.throwIfAborted()
    const html = await this.#load(url, signal)
    const page = await renderPage(bytes, html, signal)
    const chars = [...page.body]
    return { kind:'web', ref:1, title:page.title || url.hostname, url:url.href,
      body:chars.slice(0, 18000).join(''), clipped:chars.length > 18000 }
  }
}
