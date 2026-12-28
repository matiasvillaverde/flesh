import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './engine.mjs'
import { problem, requireThat, Problem, strictObject } from './errors.mjs'

const files = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']], ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/view.js', ['view.js', 'text/javascript']], ['/horizon.svg', ['horizon.svg', 'image/svg+xml']], ['/auth.js', ['auth.js', 'text/javascript']]
])
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
}
const line = obj => JSON.stringify(obj) + '\n'
const publicError = cause => {
  const err = problem(cause)
  return { code: err.code, message: err.message, status: err.status }
}

function authenticated(req, origin, token) {
  const value = Buffer.from(req.headers.authorization || '')
  const expected = Buffer.from('Bearer ' + token)
  return req.headers.origin === origin && (!req.headers['sec-fetch-site'] ||
    req.headers['sec-fetch-site'] === 'same-origin') &&
    value.length === expected.length && timingSafeEqual(value, expected)
}

async function body(req) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json' &&
    !req.headers['content-encoding'], 'invalid_type', 'Use JSON.', 415)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    requireThat(size < 144000, 'too_large', 'Use a smaller document.', 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { throw new Problem('invalid_json', 'Check the JSON body.') }
}

export async function serve({ app, store, cloud, port = 0, demo = false }) {
  const token = randomBytes(32).toString('hex')
  const active = new Set()
  let origin
  const server = createServer({ headersTimeout: 5000, requestTimeout: 12000,
    keepAliveTimeout: 3000, maxHeaderSize: 8192 }, async (req, res) => {
    const send = (status, type, data) => {
      res.writeHead(status, { ...headers, 'Content-Type': type + '; charset=utf-8' })
      res.end(data)
    }
    const json = (obj, status = 200) => send(status, 'application/json', line(obj))
    try {
      requireThat('http://' + req.headers.host === origin && req.socket.remoteAddress === '127.0.0.1',
        'host', 'Use the printed loopback address.', 403)
      if (req.method === 'GET') {
        if (req.url.startsWith('/auth/callback?') && !demo) {
          let message
          try {
            await cloud.finish(new URL(req.url, origin).searchParams)
            app.clearPreviews()
            message = 'Connected. Return to Flesh.'
          } catch { message = 'Could not connect. Return to Flesh and check your account permissions.' }
          return send(200, 'text/html', `<!doctype html><html lang="en"><meta charset="utf-8"><title>Flesh</title><link rel="stylesheet" href="/style.css"><main class="callback"><h1>${message}</h1><p>You can close this tab.</p></main><script src="/auth.js"></script></html>`)
        }
        const file = files.get(req.url)
        requireThat(file, 'not_found', 'Page unavailable.', 404)
        return send(200, file[1], readFileSync(join(root, 'web', file[0])))
      }
      requireThat(req.method === 'POST', 'method', 'Use POST.', 405)
      requireThat(authenticated(req, origin, token), 'unauthorized', 'Reopen the link printed by Flesh.', 403)
      const data = await body(req)
      if (req.url === '/api/ask' || req.url === '/api/cloud') {
        requireThat(active.size < 2, 'busy', 'Finish or stop another request first.', 429)
        const ctl = new AbortController()
        active.add(ctl)
        res.on('close', () => { if (!res.writableEnded) ctl.abort() })
        res.writeHead(200, { ...headers, 'Content-Type': 'application/x-ndjson; charset=utf-8' })
        res.flushHeaders()
        const onText = text => { if (!res.destroyed) res.write(line({ delta: text })) }
        const onStatus = status => { if (!res.destroyed) res.write(line({ status })) }
        try {
          const result = await (req.url === '/api/ask' ? app.ask(data, ctl.signal, onText, onStatus) :
            app.reviewCloud(data, ctl.signal, onText))
          res.end(line({ result }))
        } catch (e) {
          if (!res.destroyed) res.end(line({ error: publicError(e) }))
        } finally { active.delete(ctl) }
        return
      }
      switch (req.url) {
        case '/api/state': return json(app.state())
        case '/api/local/models': return json(await app.localModels(data))
        case '/api/local/select': return json(app.useLocal(data))
        case '/api/entry':
          strictObject(data, ['id'])
          return json(store.get(data.id))
        case '/api/propose': return json(store.propose(data))
        case '/api/review':
          strictObject(data, ['id', 'digest', 'accept'])
          return json(store.resolve(data))
      }
      if (req.url.startsWith('/api/account/') && !demo) {
        strictObject(data, ['key'])
        switch (req.url) {
          case '/api/account/start': return json(await cloud.begin(origin, data.key))
          case '/api/account/select':
            app.clearPreviews()
            return json(await cloud.select(data.key))
          case '/api/account/out':
            app.clearPreviews()
            return json(await cloud.signOut(data.key))
          case '/api/account/welcome':
            cloud.dismiss()
            return json({ ok: true })
        }
      }
      throw new Problem('not_found', 'Unknown operation.', 404)
    } catch (e) {
      const error = publicError(e)
      if (!res.headersSent) json({ error }, error.status)
      else res.destroy()
    }
  })
  server.maxConnections = 32
  server.on('clientError', (_e, socket) => { socket.destroy() })
  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', ok)
  })
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin, token, url: origin + '/#' + token,
    close() {
      for (const ctl of active) ctl.abort()
      return new Promise(ok => {
        server.close(ok)
        server.closeAllConnections()
      })
    }
  }
}
