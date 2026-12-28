import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Store } from '../host/store.mjs'
import { Assistant } from '../host/app.mjs'
import { tool } from '../host/browser.mjs'
import { ChatGPT } from '../host/chatgpt.mjs'
import { serve } from '../host/server.mjs'

process.umask(0o077)

export function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'flesh-case-'))
  let now = new Date(2026, 11, 25, 10, 0).getTime()
  const clock = () => now
  const store = new Store(dir, clock)
  const settings = { local:null, decision:null, ...options.settings }
  const cloud = options.cloud ?? new ChatGPT(store, options.fetch ?? (() => { throw Error('unapproved network access') }))
  const app = new Assistant(store, settings, cloud, false, options.browser)
  const commit = (proposal, accept = true) => store.resolve(review(proposal, accept))
  const create = (kind, title, body = '', more = {}) =>
    commit(store.propose({ op:'create', entry:{ kind, title, body, ...more } })).entry
  const update = (item, body) => commit(store.propose({ op:'update',
    id:item.id, version:item.version, entry:{ kind:item.kind, title:item.title, body } })).entry
  const ask = (text, rest = {}, onText = () => {}) =>
    app.ask({ text, ...rest }, new AbortController().signal, onText)
  t.after(() => { store.close(); rmSync(dir, {recursive:true}) })
  return { dir, store, settings, cloud, app, create, update, ask, commit, clock, advance:ms => { now += ms } }
}

export const review = (p, accept = true) => ({ id:p.id, digest:p.digest, accept })
export const code = expected => err => err?.code === expected

// All model and dashboard tests stay offline, including web read tests.
export function pageFixture(body = 'The lighthouse opens at 10. Last ferry at 18:20.') {
  const reads = []
  return {
    reads,
    status:() => ({ ...tool, ready:true }),
    async read(url, signal) {
      signal.throwIfAborted()
      reads.push(url.href)
      return { kind:'web', ref:1, title:'Island guide', url:url.href, body, clipped:false }
    }
  }
}

export async function server(t, options) {
  const f = fixture(t, options)
  const ui = await serve(f)
  t.after(() => ui.close())
  const headers = { 'Content-Type':'application/json', Origin:ui.origin, Authorization:'Bearer ' + ui.token }
  const post = (path, data = {}, overrides = {}) => fetch(ui.origin + '/api/' + path,
    { method:'POST', headers:{...headers, ...overrides}, body:JSON.stringify(data) })
  return { ...f, ...ui, post, headers }
}

export async function model(t, respond) {
  const calls = []
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const input = JSON.parse(text)
    calls.push({ input, path:req.url, auth:req.headers.authorization })
    respond(input, res, calls.length)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise(ok => server.close(ok))
  })
  return { calls, endpoint:{ name:'fixture', port:server.address().port } }
}
export const sse = obj => 'data: ' + JSON.stringify(obj) + '\n\n'
export function streamText(message, finish = 'stop') {
  return sse({choices:[{delta:{ content:message }}]}) +
    sse({choices:[{delta:{},finish_reason:finish}],usage:{total_tokens:12}}) + 'data: [DONE]\n\n'
}
