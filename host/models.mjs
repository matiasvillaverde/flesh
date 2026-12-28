import { request } from 'node:http'
import { Readable } from 'node:stream'
import { Problem, requireThat } from './errors.mjs'

const intents = ['answer', 'find', 'today', 'decide', 'draft']
const routing = `Choose the single best intent for the user's sentence. Return {"intent":"label"}.
find: look up saved information, a file, notes, or a remembered fact.
today: show a schedule, the current priorities or to-do list.
decide: recommend a choice between alternatives, weigh pros or cons.
draft: write a message, reply or letter.
answer: general knowledge, normal conversation, and other requests.
Examples:
"Which of my notes lists the equipment?" -> find
"What's on my plate this morning?" -> today
"Should I take the bus or walk?" -> decide
"Help me choose a laptop" -> decide
"Write a thank you email" -> draft
"Explain photosynthesis" -> answer
Flesh handles public page reads with Blood Browser separately. You cannot request a visit.
Select a label, never perform the request.`

function endpoint(name, port) {
  if (!name) return null
  requireThat(typeof name === 'string' && /^[a-zA-Z0-9._:/-]{1,160}$/.test(name) &&
    !/(?:^|[:_/-])cloud(?:$|[:_/-])/i.test(name) && !name.includes('://'),
    'model_name', 'Choose an installed, local model. Cloud model aliases are disabled.')
  requireThat(/^\d{1,5}$/.test(String(port)) && +port >= 1024 && +port <= 65535,
    'model_port', 'Set a loopback model port between 1024 and 65535.')
  return { name, port: +port }
}

export function modelSettings(env = process.env) {
  return {
    local: endpoint(env.FLESH_LOCAL_MODEL, env.FLESH_LOCAL_PORT || 11434),
    decision: endpoint(env.FLESH_DECISION_MODEL, env.FLESH_DECISION_PORT || env.FLESH_LOCAL_PORT || 11434)
  }
}

export function statusError(status, cloud) {
  if (status === 429) return new Problem('usage_limit', cloud
    ? 'ChatGPT usage limit reached. Manage usage in ChatGPT or switch to local mode.'
    : 'The local model is busy. Check the local server.', 429)
  if (cloud && status === 401) return new Problem('sign_in',
    'ChatGPT could not verify access. Check plan permissions and sign in again.', 401)
  if (cloud && status === 403) return new Problem('ineligible',
    'ChatGPT plan access was denied. Check account eligibility and workspace policy or choose a local model.', 403)
  if (cloud && status === 503) return new Problem('plan_unavailable',
    'ChatGPT plan usage is temporarily unavailable. Choose a local model or check again later.', 503)
  return new Problem('model_response', cloud
    ? 'ChatGPT could not complete this request. Check usage and the selected model.'
    : 'Check the installed model name, available context and server settings.', 502)
}

// No proxy lookup, arbitrary hosts, redirects or inherited credentials for local inference.
async function loopback(target, payload, signal) {
  requireThat(target, 'model_missing', 'Set FLESH_LOCAL_MODEL to the name of an installed model.', 409)
  const data = payload ? JSON.stringify({ model: target.name, ...payload }) : ''
  const stream = await new Promise((ok, fail) => {
    const req = request({ host: '127.0.0.1', port: target.port, path: payload ? '/v1/chat/completions' : '/v1/models',
      method: payload ? 'POST' : 'GET', agent: false, signal, headers: { 'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data), Accept: payload?.stream ? 'text/event-stream' : 'application/json' }
    }, ok)
    req.on('error', () => fail(signal.aborted ? signal.reason :
      new Problem('model_offline', 'Local model unavailable. Check its port and start the server.', 503)))
    req.end(data)
  })
  if (stream.statusCode !== 200) {
    stream.destroy()
    throw statusError(stream.statusCode, false)
  }
  return new Response(Readable.toWeb(stream))
}

// Only an explicit user action can query one of these two local services.
// CLI configuration is separate and may name a custom unprivileged port.
export async function discover(server) {
  const port = server === 'ollama' ? 11434 : server === 'llama.cpp' ? 8080 : null
  requireThat(port, 'server', 'Choose Ollama or llama.cpp.')
  const response = await loopback({ port }, null, AbortSignal.timeout(4500))
  let data = ''
  for await (const line of lines(response, 256000)) data += line
  const catalog = json(data)?.data
  requireThat(Array.isArray(catalog), 'catalog', 'Invalid local model catalog.')
  const models = []
  for (const item of catalog.slice(0, 100)) {
    try {
      if (item?.id && endpoint(item.id, port)) models.push(item.id)
    } catch { /* Omit entries unsuitable for local inference. */ }
  }
  requireThat(models.length, 'empty_catalog', 'This server did not list any usable models.', 409)
  return { port, models }
}

export async function* lines(response, budget = 1_048_576) {
  if (!response.body) throw new Problem('empty', 'The server returned no data.', 502)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let tail = ''
  for await (const chunk of response.body) {
    budget -= chunk.byteLength
    requireThat(budget >= 0, 'model_limit', 'Model response was too large. Try a shorter request.', 502)
    const parts = (tail + decoder.decode(chunk, { stream: true })).split('\n')
    tail = parts.pop()
    for (const part of parts) yield part.replace(/\r$/, '')
  }
  tail += decoder.decode()
  if (tail) yield tail
}

function json(str) {
  try { return JSON.parse(str) } catch {
    throw new Problem('model_format', 'The server returned an unreadable answer.', 502)
  }
}

export async function classify(config, text, outer) {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(20_000)])
  const response = await loopback(config, {
    messages: [{ role: 'system', content: routing }, { role: 'user', content: text }],
    response_format: { type: 'json_schema', json_schema: {
      name: 'route', strict: true, schema: { type: 'object', additionalProperties: false,
        required: ['intent'], properties: { intent: { type: 'string', enum: intents } } }
    } },
    // Ollama and llama.cpp use different controls for short structured replies.
    max_tokens: 48, stream: false, temperature: 0, reasoning_effort:'none',
    chat_template_kwargs: { enable_thinking: false }
  }, signal)
  let data = ''
  for await (const line of lines(response, 32_768)) data += line
  const choice = json(data)?.choices?.[0]
  let hint
  if (choice?.finish_reason === 'stop') {
    try { hint = JSON.parse(choice.message?.content) } catch { /* missing structured answer */ }
  }
  requireThat(hint && Object.keys(hint).length === 1 && intents.includes(hint.intent),
    'bad_route', 'The decision model could not classify this. Use /ask, /find or /task.', 502)
  return hint.intent
}

// Require both the provider's final state and a usable text payload. A broken
// stream never silently becomes a final answer or an entry in the library.
export async function consume(response, cloud, signal, onText) {
  let answer = '', done = false, finish = false, tokens
  try {
    for await (const line of lines(response, 2_097_152)) {
      signal.throwIfAborted()
      if (!line.startsWith('data:')) continue
      const part = line.slice(5).trimStart()
      if (!cloud && part === '[DONE]') { done = finish; break }
      const event = json(part)
      if (event?.error || ['error', 'response.failed', 'response.incomplete'].includes(event?.type)) {
        throw statusError(502, cloud)
      }
      if (cloud && event.type === 'response.completed') {
        done = event.response?.status === 'completed'
        tokens = event.response?.usage?.total_tokens
        break
      }
      if (!cloud) {
        const cause = event?.choices?.[0]?.finish_reason
        if (cause === 'length') throw new Problem('truncated', 'The model reached its answer limit. Ask for a shorter result.', 502)
        if (cause) finish = cause === 'stop'
        if (event?.usage) tokens = event.usage.total_tokens
      }
      const delta = cloud ? (event.type === 'response.output_text.delta' ? event.delta : null)
        : event?.choices?.[0]?.delta?.content
      if (typeof delta !== 'string' || !delta) continue
      requireThat(answer.length + delta.length <= 24000, 'model_limit', 'Answer exceeded the display limit.', 502)
      answer += delta
      onText(delta)
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof Problem) throw e
    throw new Problem('model_stream', 'Connection interrupted. The partial answer has been discarded.', 502)
  }
  signal.throwIfAborted()
  requireThat(done && answer.trim(), 'incomplete', 'The model did not return a complete answer.', 502)
  return { text: answer.trim(), tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null }
}

export async function localAnswer(config, prompt, outer, onText) {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(120_000)])
  const response = await loopback(config, {
    messages: [{ role: 'system', content: prompt.instructions }, { role: 'user', content: prompt.input }],
    max_tokens: 640, stream: true, stream_options: { include_usage: true }, temperature: 0.1,
    chat_template_kwargs: { enable_thinking: false }
  }, signal)
  return consume(response, false, signal, onText)
}
