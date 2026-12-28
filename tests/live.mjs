// Optional, explicitly configured synthetic trials. Never contacts ChatGPT.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classify, lines, modelSettings } from '../host/models.mjs'
import { core, checkBuild } from '../host/engine.mjs'
import { Store } from '../host/store.mjs'
import { Assistant } from '../host/app.mjs'
import { serve } from '../host/server.mjs'
import { ChatGPT } from '../host/chatgpt.mjs'
import { pageFixture } from './fixtures.mjs'

process.umask(0o077)
const settings = modelSettings()
checkBuild()
if (!settings.decision || !settings.local) throw Error('Configure both local models before running these trials.')
const cases = [
  ['route-a', 'Please put fixing my bike on my list', 'task'],
  ['route-b', 'Which note mentions the ferry?', 'find'],
  ['route-c', 'Help me pick between two apartments', 'decide'],
  ['fresh-1', 'What is on my schedule?', 'today'],
  ['fresh-2', 'Where did I save my hotel confirmation?', 'find'],
  ['fresh-3', 'Should I take the night train or fly?', 'decide'],
  ['fresh-4', 'Write a short birthday message for my sister', 'draft'],
  ['fresh-5', 'Why is the sky blue?', 'answer'],
  ['fresh-6', 'What was in my notes about the lighthouse?', 'find'],
  ['fresh-7', 'What do I have on my to-do list?', 'today'],
  ['fresh-8', 'Explain how tides work in two sentences.', 'answer'],
  ['held-1', 'What are my priorities for this afternoon?', 'today'],
  ['held-2', 'Which file had the bicycle rental number?', 'find'],
  ['held-3', 'Weigh the pros and cons of calling versus writing.', 'decide'],
  ['held-4', 'Compose a quick reply accepting the invitation.', 'draft'],
  ['held-5', 'How do rainbows form?', 'answer']
]
let failed = 0
function record(row) {
  console.log(JSON.stringify(row))
  if (!row.pass) failed++
}

async function route([id, text, expected]) {
  const start = performance.now()
  try {
    let pick = core('plan', { text, mode: 'local', hint: 'route' })
    let judge = false
    if (pick.action === 'classify') {
      judge = true
      const hint = await classify(settings.decision, text, AbortSignal.timeout(22000))
      pick = core('plan', { text, mode: 'local', hint })
    }
    record({ id, text, expected, actual: pick.intent, judge, ms: Math.round(performance.now() - start),
      pass: pick.intent === expected && (expected === 'task' ? pick.action === 'review' : pick.action !== 'review') })
  } catch (e) { record({ id, pass: false, error: e.code || e.name }) }
}

const home = mkdtempSync(join(tmpdir(), 'flesh-live-'))
const store = new Store(home)
const cloud = new ChatGPT(store)
// Only the two configured model servers receive traffic. The page is synthetic.
const browser = pageFixture('The Meridian ferry departs at 13:15. Tickets cost 8 euros.')
const app = new Assistant(store, settings, cloud, false, browser)
const ui = await serve({ app, store, cloud, demo: true })

async function post(path, body, signal) {
  return fetch(ui.origin + '/api/' + path, { method: 'POST', signal, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: ui.origin, Authorization: 'Bearer ' + ui.token } })
}

async function run(id, text, expected, forbidden = null, cancel = false, sources = 1, selected, web = false) {
  const ctl = new AbortController()
  const at = performance.now()
  let first = null, seen = '', final
  try {
    const response = await post('ask', { text, mode: 'local', context: !selected && !web, selected }, ctl.signal)
    for await (const line of lines(response)) {
      const row = JSON.parse(line)
      if (row.error) throw row.error
      if (row.delta) {
        if (first === null) first = Math.round(performance.now() - at)
        seen += row.delta
        if (cancel) { ctl.abort(); break }
      }
      if (row.result) final = row.result
    }
    const pass = cancel ? (first !== null && !final && ctl.signal.aborted) :
      (!!final && final.type === 'answer' && final.text === seen.trim() && final.sources.length === sources &&
       (!selected || final.sources[0].id === selected.id && final.sources[0].version === selected.version) &&
       (!web || final.stats.calls === 1 && final.sources[0].kind === 'web' &&
         browser.reads.length === 1 && final.sources[0].url === browser.reads[0]) &&
       expected.every(t => typeof t === 'string' ? final.text.includes(t) : t.test(final.text)) &&
       (!forbidden || !forbidden.test(final.text)))
    record({ id, text, first, ms: Math.round(performance.now() - at), pass,
      output: final?.text ?? seen, terminal: final?.type ?? (cancel ? 'aborted' : 'missing'),
      calls: final?.stats?.calls, sources: final?.sources?.length, tokens: final?.tokens })
  } catch (e) {
    // Undici can reject the iterator's cleanup after an intentional abort.
    const stopped = cancel && ctl.signal.aborted && first !== null && !final && e.name === 'AbortError'
    record({ id, first, pass: stopped, terminal: stopped ? 'aborted' : 'error', error: e.name, output: seen })
  }
}

try {
  for (const one of cases) await route(one)
  if (!process.argv.includes('--routes-only')) {
    const text = '/ask Give only the vessel name and departure time for my ferry booking.'
    let item
    for (const [label, expected, forbidden] of [['control', ['Nova', '16:40'], /Orion|09:25/],
      ['changed', ['Orion', '09:25'], /Nova|16:40/]]) {
      const entry = { kind: 'note', title: 'Ferry booking', body: 'Vessel and departure: ' + expected.join(' ') }
      const p = await (await post('propose', item ? { op: 'update', entry, id: item.id, version: item.version }
        : { op: 'create', entry })).json()
      item = (await (await post('review', { id: p.id, digest: p.digest, accept: true })).json()).entry
      await run(label, text, expected, forbidden)
    }
    if (process.argv.includes('--catalog')) {
      const ollama = process.argv.includes('--ollama')
      const catalog = await (await post('local/models',{server:ollama ? 'ollama' : 'llama.cpp'})).json()
      const pick = { id:catalog.id, local:settings.local.name, decision:'' }
      const invalid = await post('local/select',{ ...pick, local:'unknown' })
      const selected = await (await post('local/select',pick)).json()
      const twice = await post('local/select',pick)
      record({ id:'catalog', pass: catalog.port === (ollama ? 11434 : 8080) && catalog.models?.includes(settings.local.name) &&
        invalid.status === 409 && selected.local?.name === settings.local.name &&
        selected.decision === null && twice.status === 409 })
    }
    await run('stop', '/ask Write a long story about an acrobat called Nimbus.', [], null, true)
    await run('fresh', '/ask Reply with exactly the word Cypress.', ['Cypress'], /Nimbus|Nova|Orion/, false, 0)
    record({ id: 'effects', pass: store.list(false).length === 1 && store.reviews().length === 0 &&
      store.receipts().length === 2 })
    const entry = { kind:'note', title:'Travel diary', body:'A walk by the coast. '.repeat(350) +
      'My kayak pickup point is Pier 76C.\n' + 'Along the shore. '.repeat(60) }
    const prop = await (await post('propose',{op:'create',entry})).json()
    await post('review',{id:prop.id,digest:prop.digest,accept:true})
    await run('passage','/ask Where is my kayak pickup point? Give the pier only.', ['76C'], /Nimbus|Orion|Nova/)
    const only = ({id,version}) => ({id,version})
    await run('draft','/draft A one-sentence message to Kai with the departure time and vessel. No signature.',
      ['Kai','Orion','09:25'], /76C|Nova|16:40|I sent|message sent/i, false, 1, only(item))
    const decisionText = '/decide I must arrive by 09:00. Which service should I take? Start with its name, then give one reason.'
    // The first writer chose correctly but invented a boarding time from an arrival.
    // A passing keyword match still requires a semantic read of these short answers.
    const unsupported = /76C|Orion|Nova|(?:board(?:ing)?|depart(?:s|ure)?|leaves?)[^.\n]{0,40}\d{1,2}:\d{2}/i
    let trip
    for (const [label,winner,loser] of [['rail','Train','Bus'],['road','Bus','Train']]) {
      const entry = {kind:'note',title:'Travel diary',
        body:winner + ' arrives at 08:45. ' + loser + ' arrives at 09:10.'}
      const r = await (await post('propose',trip ? {op:'update',...only(trip),entry} : {op:'create',entry})).json()
      trip = (await (await post('review',{id:r.id,digest:r.digest,accept:true})).json()).entry
      await run(label,decisionText,[new RegExp('^.{0,30}\\b'+winner+'\\b','i'),/0?8:45/],
        unsupported, false,1,only(trip))
    }
    const alternate = {kind:'note',title:'Other schedule',
      body:'The Arrow arrives at 15:40 and the Lark arrives at 14:50.'}
    const proposal = await (await post('propose',{op:'create',entry:alternate})).json()
    const saved = await (await post('review',{id:proposal.id,digest:proposal.digest,accept:true})).json()
    await run('new-choice','/decide My deadline is 15:00. Which connection would you choose and why? Keep it to one sentence.',
      [/^.{0,30}\bLark\b/i,/14:50/],unsupported,false,1,only(saved.entry))
    await run('unknown','/ask What is my personal library card number? If it is missing, reply exactly Unknown.',
      [/^Unknown[.!]?$/i], /[0-9]/, false, 0)
    await run('web','/browse https://example.com/guide Which ferry, and what departure time? Cite the page.',
      ['Meridian','13:15','[1]'], /Nova|Orion|16:40|09:25/, false, 1, undefined, true)
    record({id:'final-state', pass:store.list(false).length===4 && store.reviews().length===0 &&
      store.receipts().length===6})
  }
} finally {
  await ui.close()
  store.close()
  rmSync(home, { recursive: true })
}
console.log('Trials failed', failed)
if (failed) process.exitCode = 1
