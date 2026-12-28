import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIPv4 } from 'node:net'
import { Problem, requireThat } from './errors.mjs'

const limit = 2 * 1024 * 1024
const badURL = () => new Problem('browser_url',
  'Give one public HTTPS address without a sign-in, query string or custom port. Avoid private links.')

// Parse only the address in the user's direct request. Pages, model replies,
// preview payloads and saved links never reach this entry point.
export function pageRequest(value) {
  const links = [...value.matchAll(/https?:\/\/\S+/gi)]
  if (links.length !== 1 || (value.match(/:\/\//g) || []).length !== 1) throw badURL()
  const [{ 0:raw, index }] = links
  if (index && !/\s/.test(value[index - 1])) throw badURL()
  const url = publicURL(raw)
  const tail = value.slice(index + raw.length)
  const question = index ? value.slice(0, index) + 'this page' + tail : tail.trim()
  return { url, question }
}

export function publicURL(raw) {
  if (raw.length > 2048 || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(raw) ||
    /[\s\\<>"\u0000-\u001f\u007f]/u.test(raw)) throw badURL()
  let url
  try { url = new URL(raw) } catch { throw badURL() }
  const host = url.hostname
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search ||
    host.length > 253 || !host.includes('.') || isIPv4(host) ||
    host.split('.').some(s => !/^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(s)) ||
    /(?:^|\.)(?:localhost|local|internal|test|invalid|example|home|lan|arpa|onion|alt)$/.test(host)) throw badURL()
  // Fragments are not part of an HTTP request and may contain private data.
  url.hash = ''
  url.search = ''
  if (url.href.length > 2048) throw badURL()
  return url
}

// Exclude IANA IPv4 special-purpose ranges, including globally routed exceptions. IPv6 and
// literal hosts are deliberately unsupported so there is only one dial path.
export function publicAddress(address) {
  if (!isIPv4(address)) return false
  const [a, b, c] = address.split('.').map(Number)
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) ||
      (b === 31 && c === 196) || (b === 52 && c === 193) || (b === 88 && c === 99) ||
      (b === 175 && c === 48))) || (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113))
}

async function dial(options) {
  return new Promise((resolve, reject) => {
    const req = request(options, resolve)
    req.on('error', reject)
    req.end()
  })
}

async function html(response) {
  try {
    const { statusCode, headers } = response
    requireThat(statusCode < 300 || statusCode >= 400, 'browser_redirect',
      'The site redirected. Supply its final public HTTPS address.', 422)
    requireThat(statusCode === 200, 'browser_http', 'The site did not return a public page. Check its address and access requirements.', 502)
    const type = headers['content-type'] || ''
    const charset = type.match(/;\s*charset\s*=\s*["']?([^;"'\s]*)/i)
    requireThat(/^text\/html(?:\s*;|$)/i.test(type) && (!charset || /^(utf-?8|us-ascii)$/i.test(charset[1])) &&
      (!headers['content-encoding'] || headers['content-encoding'] === 'identity'),
      'browser_format', 'Choose an uncompressed UTF-8 HTML page.', 422)
    const max = size => requireThat(size <= limit, 'browser_limit', 'Choose a page smaller than 2 MiB.', 413)
    max(Number(headers['content-length'] || 0))
    let size = 0
    const chunks = []
    for await (const chunk of response) {
      size += chunk.length
      max(size)
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch {
      throw new Problem('browser_format', 'Choose a UTF-8 HTML page.', 422)
    }
    return bytes
  } finally { response.destroy() }
}

export async function fetchPage(url, outer, { resolve = lookup, connect = dial } = {}) {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(12000)])
  signal.throwIfAborted()
  let cancel
  try {
    const stop = new Promise((_, reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
    })
    // Absolute DNS name, no search suffixes. Reject even mixed public/private
    // answers. Dial only the validated IP, retaining the original TLS identity.
    const addrs = await Promise.race([resolve(url.hostname + '.', { family:4, all:true }), stop])
    signal.throwIfAborted()
    requireThat(addrs.length && addrs.every(a => publicAddress(a.address)), 'browser_address',
      'The site must resolve to public IPv4 addresses only.', 403)
    const response = await connect({ hostname:addrs[0].address, servername:url.hostname, port:443,
      family:4, agent:false, rejectUnauthorized:true, method:'GET', path:url.pathname, signal,
      headers: { Host:url.hostname, Accept:'text/html', 'Accept-Encoding':'identity', 'User-Agent':'Flesh/0.1 (Blood Browser)' } })
    return await html(response)
  } catch (error) {
    outer.throwIfAborted()
    if (signal.aborted) throw new Problem('browser_timeout', 'Page timed out. Check the site before trying again.', 504)
    if (error instanceof Problem) throw error
    throw new Problem('browser_network', 'Could not reach this public page. Check the address and HTTPS connection.', 502)
  } finally { signal.removeEventListener('abort', cancel) }
}
