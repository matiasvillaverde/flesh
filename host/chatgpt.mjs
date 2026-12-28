// Sign in with ChatGPT for a personal, locally hosted app.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Problem, requireThat } from './errors.mjs'
import { consume, lines, statusError } from './models.mjs'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const initial = 'dynamic_agent_client'
const grant = 'chatgpt.tokens.use.direct'
const random = () => randomBytes(32).toString('base64url')
const denied = () => new Problem('sign_in', 'Sign-in failed. Check this account and start a fresh sign-in.', 401)

async function boundedJSON(response) {
  if (!response.ok) throw statusError(response.status, true)
  let data = ''
  for await (const line of lines(response)) data += line
  try { return JSON.parse(data) } catch { throw denied() }
}

// Keep the identity provider and resource fixed. Never forward a bearer token
// to a redirected endpoint, configurable base URL or the local model.
async function send(fetcher, url, init) {
  try {
    return await fetcher(url, { signal: AbortSignal.timeout(20000), ...init, redirect: 'error' })
  } catch {
    init.signal?.throwIfAborted()
    throw new Problem('provider_offline', 'OpenAI did not respond. Check your connection.', 503)
  }
}

async function verifyID(fetcher, token, client, nonce) {
  try {
    const { jwtVerify, createLocalJWKSet } = await import('jose')
    const keys = await boundedJSON(await send(fetcher, issuer + '/.well-known/jwks.json', {}))
    const { payload } = await jwtVerify(token, createLocalJWKSet(keys), {
      algorithms: ['RS256'], issuer, audience: client, requiredClaims: ['sub', 'exp', 'iat'],
      clockTolerance: 5
    })
    if (typeof payload.sub !== 'string' || !payload.sub || (nonce && payload.nonce !== nonce) ||
      (payload.azp && payload.azp !== client) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== client)) throw denied()
    return payload
  } catch { throw denied() }
}

function tokens(data, previous = {}) {
  const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/) : previous.scopes
  requireThat(Array.isArray(scopes), 'no_grant', 'No permission was granted. Check your account settings.', 403)
  requireThat(typeof data.access_token === 'string' && data.access_token &&
    data.token_type?.toLowerCase() === 'bearer' && Number.isFinite(data.expires_in) && data.expires_in > 0,
    'bad_token', 'Invalid account response. Please sign in again.', 401)
  return { access: data.access_token, refresh: data.refresh_token || previous.refresh,
    expires: Date.now() + data.expires_in * 1000, scopes }
}

function unique(params, key) {
  const all = params.getAll(key)
  if (all.length > 1) throw denied()
  return all[0]
}

export class ChatGPT {
  #store
  #fetch
  #pending
  #attempt = 0
  #closing = new Set()
  #accounts
  #sessions = new Map()
  #refreshing = new Map()
  #active
  #catalog = []
  #epoch = 0
  #abort = new AbortController()

  constructor(store, fetcher = fetch) {
    this.#store = store
    this.#fetch = fetcher
    this.#accounts = JSON.parse(store.setting('registrations') ?? '[]')
  }

  // Registration identity survives restart. Bearer, refresh and ID tokens are
  // confined to this process. No browser storage, Codex credential reuse or API keys.
  status() {
    return { accounts: this.#accounts.map(({ key, label, disabled }) => ({ key, label,
        signedIn: this.#sessions.has(key) && !this.#closing.has(key), disabled: !!disabled })),
      active: this.#active || null, models: this.#catalog, welcome: !!this.#active && !this.#store.setting('welcomed') }
  }
  dismiss() { if (this.#active) this.#store.set('welcomed', 'yes') }

  async begin(origin, key) {
    const attemptId = ++this.#attempt
    this.#pending = null
    try { await import('jose') } catch {
      throw new Problem('missing_jose', 'Run npm ci --ignore-scripts in the Flesh directory to enable ChatGPT.', 503)
    }
    const saved = this.#accounts.find(a => a.key === key)
    if (attemptId !== this.#attempt || (key && !saved) || this.#closing.has(key)) throw denied()
    requireThat(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'origin', 'Use the local dashboard.')
    let host = this.#store.setting('oauth-host')
    if (!host) {
      host = 'urn:uuid:' + randomUUID()
      this.#store.set('oauth-host', host)
    }
    const attempt = { attemptId, state: random(), verifier: random(), nonce: random(), saved,
      redirect: origin + '/auth/callback', until: Date.now() + 300000 }
    this.#pending = attempt
    const params = new URLSearchParams({
      client_id: saved?.client ?? initial, ext_agent_host_id: host,
      response_type: 'code', redirect_uri: attempt.redirect, state: attempt.state,
      nonce: attempt.nonce, scope: 'openid profile email offline_access resource.invoke ' + grant,
      resource, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url')
    })
    if (!saved) params.set('agent_name_hint', 'Flesh')
    if (saved?.disabled) params.set('prompt', 'consent')
    return { url: issuer + '/api/accounts/authorize?' + params }
  }

  async #post(path, values) {
    return send(this.#fetch, issuer + '/api/accounts/oauth/' + path,
      { method: 'POST', body: new URLSearchParams(values) })
  }

  #save() {
    this.#store.set('registrations', JSON.stringify(this.#accounts))
  }

  async finish(params) {
    const a = this.#pending
    if (!a || a.until <= Date.now() || unique(params, 'state') !== a.state) throw denied()
    this.#pending = null
    if (params.has('error')) throw denied()
    const client = unique(params, 'client_id') ?? a.saved?.client
    const code = unique(params, 'code')
    if (!code || !client || client === initial || !/^[a-zA-Z0-9._:-]{1,256}$/.test(client) ||
      (a.saved && client !== a.saved.client)) throw denied()
    let account = a.saved ?? this.#accounts.find(x => x.client === client)
    // Preserve the issued client even if exchange fails. Unverified registrations
    // have no session, identity or plan access.
    if (!account) {
      account = { key: random(), client, label: 'Registration ' + (this.#accounts.length + 1) }
      this.#accounts.push(account)
      this.#save()
    }
    const data = await boundedJSON(await this.#post('token', {
      grant_type: 'authorization_code', client_id: client, code, code_verifier: a.verifier,
      redirect_uri: a.redirect, resource
    }))
    const claims = await verifyID(this.#fetch, data.id_token, client, a.nonce)
    if (account.subject && claims.sub !== account.subject) throw denied()
    const session = tokens(data)
    if (a.attemptId !== this.#attempt || this.#closing.has(account.key) || a.until <= Date.now()) {
      await this.#revoke(account, session)
      throw denied()
    }
    account.subject = claims.sub
    account.label = (claims.email ?? 'ChatGPT') + ' · ' + (this.#accounts.indexOf(account) + 1)
    account.disabled = !session.scopes.includes(grant)
    this.#save()
    this.#sessions.set(account.key, session)
    if (account.disabled) {
      if (this.#active === account.key) this.#switch(null)
      return this.status()
    }
    return this.select(account.key)
  }

  #switch(key) {
    this.#epoch++
    this.#abort.abort()
    this.#abort = new AbortController()
    this.#catalog = []
    this.#active = key
  }

  async select(key) {
    if (this.#closing.has(key) || !this.#sessions.get(key)?.scopes.includes(grant)) throw denied()
    this.#attempt++
    this.#pending = null
    this.#switch(key)
    const epoch = this.#epoch
    const bearer = await this.#access(key)
    if (epoch !== this.#epoch) throw denied()
    const data = await boundedJSON(await send(this.#fetch, resource + '/models', {
      headers: { Authorization: 'Bearer ' + bearer }
    }))
    if (epoch !== this.#epoch) throw denied()
    this.#catalog = (data.models ?? []).filter(m => m.visibility === 'list' && typeof m.slug === 'string')
      .map(m => ({ slug: m.slug, name: m.display_name || m.slug }))
    return this.status()
  }

  async #access(key) {
    const old = this.#sessions.get(key)
    if (!old?.scopes.includes(grant)) throw denied()
    if (old.expires > Date.now() + 60_000) return old.access
    if (!old.refresh) throw denied()
    if (!this.#refreshing.has(key)) {
      const account = this.#accounts.find(x => x.key === key)
      const renew = async () => {
        const data = await boundedJSON(await this.#post('token', { grant_type: 'refresh_token',
          client_id: account.client, refresh_token: old.refresh, resource }))
        if (data.id_token) {
          const claims = await verifyID(this.#fetch, data.id_token, account.client)
          if (claims.sub !== account.subject) throw denied()
        }
        if (this.#sessions.get(key) !== old) throw denied()
        const session = tokens(data, old)
        this.#sessions.set(key, session)
        if (!session.scopes.includes(grant)) {
          account.disabled = true
          this.#save()
          if (this.#active === key) this.#switch(null)
          throw denied()
        }
        return session.access
      }
      this.#refreshing.set(key, renew().finally(() => this.#refreshing.delete(key)))
    }
    return this.#refreshing.get(key)
  }

  async #revoke(account, session) {
    if (!session?.refresh || !account) return false
    // Only revocation is idempotent and retried. Never replay inference or exchange.
    for (let i = 0; i < 2; i++) {
      if (i) await delay(350)
      try {
        const r = await this.#post('revoke', { token: session.refresh, token_type_hint: 'refresh_token',
          client_id: account.client })
        if (r.status < 500) return r.status === 200
      } catch { /* report unconfirmed remote sign-out if both attempts fail */ }
    }
    return false
  }

  async signOut(key) {
    if (this.#closing.has(key) || !this.#sessions.has(key)) throw denied()
    this.#attempt++
    this.#pending = null
    this.#closing.add(key)
    if (this.#active === key) this.#switch(null)
    try {
      await this.#refreshing.get(key)?.catch(() => {})
      const account = this.#accounts.find(a => a.key === key)
      return { revoked: await this.#revoke(account, this.#sessions.get(key)) }
    } finally {
      this.#sessions.delete(key)
      this.#closing.delete(key)
    }
  }

  binding(model) {
    const account = this.#accounts.find(a => a.key === this.#active)
    requireThat(account && !account.disabled && this.#sessions.has(account.key), 'sign_in', 'Sign in with ChatGPT in Settings.', 401)
    requireThat(this.#catalog.some(m => m.slug === model), 'bad_model', 'Choose an available ChatGPT model.')
    return { account: account.label, key: account.key, epoch: this.#epoch, model }
  }

  async answer({ key, epoch, model }, prompt, outer, onText, beforeSend) {
    if (epoch !== this.#epoch || this.binding(model).key !== key) throw denied()
    const signal = AbortSignal.any([outer, this.#abort.signal, AbortSignal.timeout(120000)])
    const bearer = await this.#access(key)
    signal.throwIfAborted()
    beforeSend()
    const response = await send(this.#fetch, resource + '/responses', {
      method: 'POST', signal,
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ model, store: false, stream: true, instructions: prompt.instructions,
        input: [{ role: 'user', content: prompt.input }] })
    })
    if (!response.ok) throw statusError(response.status, true)
    return consume(response, true, signal, onText)
  }
}
