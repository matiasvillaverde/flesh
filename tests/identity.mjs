// In-process OpenID provider for protocol tests. No account, network or real secrets.
import { createHash } from 'node:crypto'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { sse } from './fixtures.mjs'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const { privateKey, publicKey } = await generateKeyPair('RS256')
const key = { ...await exportJWK(publicKey), kid:'flesh-test-key', alg:'RS256' }
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'

export function identity() {
  const calls = []
  const options = { scope, subject:'demo-A', nonce:null, audience:null, status:200, revoke:200,
    life:3600, response:'A complete answer.', expired:false, moreModels:[] }
  let pending
  async function fakeFetch(url, init) {
    if (init.redirect !== 'error') throw Error('Must not follow redirects')
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) :
      init.body ? JSON.parse(init.body) : null
    calls.push({url,body,auth:init.headers?.Authorization})
    if (url === issuer + '/.well-known/jwks.json') return Response.json({ keys:[key] })
    if (url === issuer + '/api/accounts/oauth/token') {
      if (body.grant_type === 'refresh_token') {
        return Response.json({ access_token:'fresh-credential', refresh_token:'rotated-credential',
          token_type:'Bearer', expires_in:3600, ...options.refresh })
      }
      const codeChallenge = createHash('sha256').update(body.code_verifier).digest('base64url')
      if (codeChallenge !== pending.get('code_challenge') || body.redirect_uri !== pending.get('redirect_uri') ||
        body.resource !== resource || body.client_id === 'dynamic_agent_client') throw Error('Invalid request')
      const jwt = await new SignJWT({ nonce:options.nonce ?? pending.get('nonce'),email:'dev@example.invalid' })
        .setIssuer(issuer).setAudience(options.audience ?? body.client_id).setSubject(options.subject)
        .setProtectedHeader({ alg:'RS256',kid:key.kid }).setIssuedAt()
        .setExpirationTime(options.expired ? '1h ago' : '5m').sign(privateKey)
      return Response.json({ id_token:jwt, scope:options.scope, access_token:'fixture-access',
        refresh_token:'fixture-refresh', token_type:'Bearer', expires_in:options.life })
    }
    if (url === issuer + '/api/accounts/oauth/revoke') return new Response(null, {status:options.revoke})
    if (url === resource + '/models') return Response.json({
      models:[{visibility:'list',slug:'test-model',display_name:'Test model'},
        {visibility:'hidden',slug:'private-id'}, ...options.moreModels] })
    if (url === resource + '/responses') {
      if (options.throw) throw Error('UPSTREAM_PRIVATE_DATA')
      if (options.status !== 200) return new Response('sensitive provider message', { status:options.status })
      return new Response(sse({type:'response.output_text.delta',delta:options.response}) +
        (options.missingEnd ? '' : sse({type:'response.completed',response:{status:'completed',usage:{total_tokens:12}}})))
    }
    throw Error('Unexpected request')
  }
  async function begin(cloud, key, origin = 'http://127.0.0.1:3088') {
    const {url} = await cloud.begin(origin, key)
    return authorize(url)
  }
  function authorize(url) {
    pending = new URL(url).searchParams
    return pending
  }
  const callback = (params = pending, client = 'oaiapp_fixture') => new URLSearchParams({
    state:params.get('state'), code:'fictional-code', ...(client ? {client_id:client} : {}) })
  async function signIn(cloud, key, client) {
    await begin(cloud,key)
    return cloud.finish(callback(pending,client))
  }
  return { fetch:fakeFetch, options, calls, begin, authorize, callback, signIn }
}
