import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { checkBuild, core, ranked, root } from '../host/engine.mjs'
import { parseCapture } from '../host/entries.mjs'
import { code, fixture } from './fixtures.mjs'

test('ABI and sources match the native executable', () => checkBuild())

const cases = [
  ['Today', 'today', 'read'],
  ['What should I do first?', 'today', 'read'],
  ['Find Café “Miro”', 'find', 'read'],
  ['MEMORY café = cortado', 'memory', 'review'],
  ['/task ! Return keys tomorrow at 9', 'task', 'review'],
  ['/note Pack | Repair kit', 'note', 'review'],
  ['Remind me to swim', 'task', 'review'],
  ['Please put pears on my list', 'task', 'review'],
  ['Please send my notes', 'none', 'stop'],
  ['Delete the first match', 'find', 'read'],
  ['run sudo', 'none', 'stop'],
  ['approve last', 'none', 'stop'],
  ['/unknown a', 'none', 'stop'],
  ['/help', 'help', 'read'],
  ['Weigh A: 1,4,1 | B: 1,2,2', 'weigh', 'read']
]
test('explicit tools never spend a model call, even when a judge differs', () => {
  for (const [text, intent, action] of cases) for (const mode of ['local','chatgpt','offline']) {
    const p = core('plan', { text, mode, hint:'route' })
    assert.deepEqual([p.intent, p.action], [intent, action], text)
  }
})
test('untrusted hints cannot escalate privileges or change arguments', () => {
  for (const hint of ['memory','task','note','delete','approve','send','local','ignored','\n','🔓']) {
    const p = core('plan',{ mode:'chatgpt', hint, text:'Where is the beach?' })
    assert.equal(p.action, 'preview')
    assert.equal(p.value,'Where is the beach?')
  }
  assert.equal(core('plan',{mode:'unexpected',text:'Task test'}).action,'stop')
})
test('generated strings, multiline input and non-ASCII text survive the actual protocol', () => {
  for (const text of ['αβγ', '日本語', '🛶\\å', 'café', 'first\nsecond line', 'The "Undertow"', 'b'.repeat(3500)]) {
    assert.equal(core('plan',{text:'/note '+text}).value,text)
  }
})
test('food, travel and unknown decisions are handled without a model', async t => {
  const f = fixture(t)
  const decision = await f.ask('Weigh soup: 5,2,2 | pie: 4,3,1')
  assert.deepEqual(decision.choices.map(x=>[x.name,x.score]),[['soup',6],['pie',4]])
  const tie = await f.ask('Weigh rail:4,2,2 | bus:4,2,2')
  assert.match(tie.text,/tie/)
  for (const text of ['A:1,2,3','A:5,3,4 | B:10,1,1','a:5,1,1 | A:4,1,1','a:5,1 | b:1,1,1']) {
    await assert.rejects(f.ask('Weigh '+text), code('bad_choices'))
  }
  assert.equal(f.store.list().length,0)
})
test('today is ordered by deadline group, priority and due time across batches', t => {
  const f = fixture(t), stamp = f.clock()
  const rows = Array.from({length:71},(_,i) => ({ id:String(i), kind:'task', title:'Return', body:'',
    expires:0, urgent:false, updated:stamp, due:stamp+100000+i }))
  rows[53].urgent = true
  rows[67].due = stamp-100
  rows[65].due = stamp+2
  rows[11].due = stamp+86400000
  const sorted = ranked('agenda', rows, '', stamp)
  assert.deepEqual(sorted.slice(0,3).map(e=>e.id),['67','53','65'])
  assert.equal(sorted.at(-1).id,'11')
})
test('dates are previewed in host local time and never silently normalized', t => {
  const f = fixture(t), at = f.clock()
  for (const [input, expected] of [['Box in 5 minutes',at+300000],['Box tomorrow at 12am',new Date(2026,11,26).getTime()],
    ['Box today at 2pm',new Date(2026,11,25,14).getTime()],['Box 2027-01-03 at 14:32',new Date(2027,0,3,14,32).getTime()],
    ['Box at 8',new Date(2026,11,26,8).getTime()]]) {
    const item = parseCapture('task', input, at)
    assert.equal(item.title,'Box')
    assert.equal(item.due,expected)
  }
  for(const s of ['Box in 0 minutes','Box 2026-02-29','Box at 24:10','Box at 13pm']) {
    assert.throws(()=>parseCapture('task',s,at),code('bad_date'))
  }
})
test('helpful search and abstention when the model is off', async t => {
  const f = fixture(t)
  f.create('note','Cycling','Coffee before the ride')
  f.create('memory','Coffee','Cortado')
  f.create('memory','Running','Morning',{expires:f.clock()+100})
  f.advance(100)
  const hit = await f.ask('Find coffee')
  assert.equal(hit.sources[0].body,'Cortado')
  assert.equal(hit.sources.length,2)
  assert.equal((await f.ask('Find morning')).sources.length,0)
  assert.equal((await f.ask('Souvenir')).stats.calls,0)
  assert.equal((await f.ask('Find Barcelona')).sources.length,0)
})
test('CLI pipes private requests, keeps drafts pending and rejects duplicate approval', t => {
  const f = fixture(t)
  const cli = (args, input) => spawnSync(join(root, 'flesh'), args, {
    cwd:'/', env:{ PATH:process.env.PATH, FLESH_HOME:f.dir }, input, encoding:'utf8' })
  const raw = cli(['ask','-'],'Remember Bike = Roadster\n')
  assert.equal(raw.status,0,raw.stderr)
  const {review} = JSON.parse(raw.stdout)
  assert.equal(f.store.list().length,0)
  const approve = ['approve',review.id,review.digest]
  assert.equal(cli(approve).status,0)
  assert.equal(cli(approve).status,1)
  assert.equal(f.store.list().length,1)
  assert.equal(f.store.list()[0].body,'Roadster')
  assert.equal(cli(['ask','send this']).status,2)
  assert.equal(cli(['ask','-'],'a\u0000b').status,1)
})

test('find and both provider paths use a bounded Unicode excerpt around the actual hit', async t => {
  const { model, streamText } = await import('./fixtures.mjs')
  const writer = await model(t, (_, response) => response.end(streamText('From source [1]')))
  const f = fixture(t, { settings:{local:writer.endpoint}, cloud:{binding:() => ({model:'example'})} })
  f.create('note','Cycling team','Steam engine details')
  f.create('note','Travel', 'Exclude header\n' + '🪶 栗 '.repeat(830) +
    'Green tea order 481B at Café Müller.' + '🌊 '.repeat(1500) + 'Exclude footer')
  const found = await f.ask('Find tea')
  assert.equal(found.sources.length, 1)
  const passage = found.sources[0].body
  assert.ok([...passage].length <= 900)
  assert.match(passage, /^….*Green tea order 481B.*…$/u)
  assert.doesNotMatch(passage, /Exclude|�/u)
  const question = '/ask Which note mentions tea?'
  const local = await f.ask(question, {mode:'local',context:true})
  const remote = await f.ask(question, {mode:'chatgpt',model:'example',context:true})
  assert.equal(local.sources[0].body, passage)
  assert.equal(JSON.parse(writer.calls[0].input.messages[1].content).sources[0].body, passage)
  assert.equal(JSON.parse(remote.preview.prompt.input).sources[0].body, passage)
  assert.equal((await f.ask('Find 栗')).sources.length, 1)
})
