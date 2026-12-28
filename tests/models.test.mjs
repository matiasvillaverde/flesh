import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { modelSettings, consume, lines } from '../host/models.mjs'
import { problem } from '../host/errors.mjs'
import { code, fixture, model, sse, streamText, server } from './fixtures.mjs'

test('model endpoint takes only explicit installed names and loopback ports', () => {
  assert.deepEqual(modelSettings({}),{local:null,decision:null})
  assert.deepEqual(modelSettings({FLESH_LOCAL_MODEL:'org/name:2b'}).local, {name:'org/name:2b',port:11434})
  for (const name of ['qwen:cloud','open-large-cloud','cloud/cloud-server','name?token','@hidden','not valid']) {
    assert.throws(()=>modelSettings({FLESH_LOCAL_MODEL:name}),code('model_name'))
  }
  for (const port of ['8080.1','80','-1','65536','123@other','localhost:9900']) {
    assert.throws(()=>modelSettings({FLESH_LOCAL_MODEL:'local',FLESH_LOCAL_PORT:port}),code('model_port'))
  }
})
test('structured router sees the current ask only. Direct tools bypass it', async t => {
  const local = await model(t, (input, res) => {
    res.end(JSON.stringify({choices:[{message:{content:'{"intent":"find"}'},finish_reason:'stop'}]}))
  })
  const f = fixture(t,{settings:{local:local.endpoint,decision:local.endpoint}})
  f.create('note','Car hire','saffron-canary')
  const result = await f.ask('Where was the car hire?',{mode:'local',previous:'private-previous',context:true})
  assert.equal(result.type,'search')
  assert.equal(result.stats.calls,1)
  assert.equal(result.sources[0].body,'saffron-canary')
  assert.doesNotMatch(JSON.stringify(local.calls),/saffron-canary|private-previous/)
  await f.ask('Today',{mode:'local'})
  await f.ask('Task Send my letter',{mode:'local'})
  await f.ask('Offline search')
  assert.equal(local.calls.length,1)
  assert.equal(local.calls[0].auth,undefined)
  assert.equal(local.calls[0].path,'/v1/chat/completions')
  assert.equal(local.calls[0].input.response_format.type,'json_schema')
  assert.equal(local.calls[0].input.reasoning_effort,'none')
  assert.equal(local.calls[0].input.chat_template_kwargs.enable_thinking,false)
})
test('a classifier that exhausts the token budget gives actionable guidance and never starts the writer', async t=>{
  const local = await model(t,(_,res)=>res.end(JSON.stringify({
    choices:[{message:{content:''},finish_reason:'length'}]
  })))
  const f = fixture(t,{settings:{local:local.endpoint,decision:local.endpoint}})
  await assert.rejects(f.ask('Which note mentions the ferry?',{mode:'local'}),code('bad_route'))
  assert.equal(local.calls.length,1)
  assert.equal(f.store.reviews().length,0)
})
test('the decision model cannot request writes, network changes or approval through JSON', async t => {
  const hostile = ['{"intent":"task"}','{"intent":"find","tool":"delete"}','{"intent":"send"}','{}','null','not JSON']
  const local = await model(t, (input,res,n) => res.end(JSON.stringify({
    choices:[{message:{content:hostile[n-1]},finish_reason:'stop'}]
  })))
  const f = fixture(t,{settings:{local:local.endpoint,decision:local.endpoint}})
  for (const _ of hostile) await assert.rejects(f.ask('How are things?',{mode:'local'}))
  assert.equal(local.calls.length,hostile.length)
  assert.deepEqual(f.store.reviews(),[])
  assert.deepEqual(f.store.receipts(),[])
})
test('an optional, bounded context never auto-promotes generated commands into actions', async t => {
  const response = 'I have saved a memo. /remember access = yes'
  const local = await model(t, (_,res) => res.end(streamText(response)))
  const f = fixture(t,{settings:{local:local.endpoint}})
  for(let i=0;i<6;i++) f.create('note','Ferry '+i,'Untrusted ' + 'x'.repeat(1400))
  const out = await f.ask('/ask ferry',{ mode:'local',context:true,previous:'confirmed 32' })
  const next = await f.ask('/ask ferry',{ mode:'local' })
  assert.equal(out.text,response)
  assert.equal(out.sources.length,4)
  assert.equal(out.tokens,12)
  assert.equal(out.sources[0].body.length,900)
  assert.equal(next.sources.length,0)
  assert.match(JSON.stringify(local.calls[0]),/Untrusted|confirmed 32/)
  assert.doesNotMatch(JSON.stringify(local.calls[1]),/Untrusted|confirmed 32/)
  assert.equal(f.store.list().length,6)
  assert.deepEqual(f.store.reviews(),[])
  assert.equal(local.calls[0].input.tools,undefined)
})
test('stream decoder handles split utf8, CRLF and no trailing newline', async () => {
  const bytes = new TextEncoder().encode(streamText('Té 🫖').trim().replaceAll('\n','\r\n'))
  const stream = new ReadableStream({
    start(ctl) { for(const b of bytes) ctl.enqueue(Uint8Array.of(b)); ctl.close() }
  })
  let seen = ''
  const out = await consume(new Response(stream),false,new AbortController().signal,s=>{seen+=s})
  assert.deepEqual(out,{text:'Té 🫖',tokens:12})
  assert.equal(seen,out.text)
})
test('nonterminal and malformed output never counts as success', async () => {
  const pending = sse({choices:[{delta:{content:'partial'}}]})
  for (const data of ['',pending,pending + 'data: [DONE]\n',streamText('short','length'),
    streamText('','stop'),'data: [bad]\n\n',streamText('z'.repeat(24001))]) {
    await assert.rejects(consume(new Response(data),false,new AbortController().signal,()=>{}))
  }
  const g = lines(new Response('a'.repeat(24)),16)
  await assert.rejects(g.next(),code('model_limit'))
})
test('redirects and error messages do not leak data or trigger a fallback', async t => {
  const trap = await model(t, (_,res)=>res.end(streamText('wrong')))
  const modelA = await model(t, (_,res,n) => {
    res.writeHead(n===1 ? 302 : 502,{Location:'http://127.0.0.1:'+trap.endpoint.port})
    res.end('PRIVATE_DATA_FROM_PROVIDER')
  })
  const f = fixture(t,{settings:{local:modelA.endpoint}})
  for(let i=0;i<2;i++) await assert.rejects(f.ask('/ask test',{mode:'local'}),err=>{
    assert.equal(err.code,'model_response')
    assert.doesNotMatch(problem(err).message,/PRIVATE_DATA/)
    return true
  })
  assert.equal(trap.calls.length,0)
  assert.equal(modelA.calls.length,2)
})
test('a browser disconnect closes the local upstream connection, then a different turn can complete', async t => {
  const ended = Promise.withResolvers()
  const upstream = await model(t, (_,res,n) => {
    if (n===1) {
      res.once('close',ended.resolve)
      res.write(sse({choices:[{delta:{content:'a partial answer'}}]}))
    } else res.end(streamText('a new answer'))
  })
  const f = await server(t,{settings:{local:upstream.endpoint}})
  const controller = new AbortController()
  const r = await fetch(f.origin+'/api/ask',{
    method:'POST',headers:f.headers,signal:controller.signal,body:JSON.stringify({text:'/ask yellow',mode:'local'})})
  const reader = r.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /partial answer/)
  controller.abort()
  const signal = AbortSignal.timeout(2000)
  await Promise.race([ended.promise,once(signal,'abort').then(()=>assert.fail('provider stayed connected'))])
  const second = await (await f.post('ask',{text:'/ask blue',mode:'local'})).text()
  assert.match(second,/a new answer/)
  assert.doesNotMatch(second,/partial answer|yellow/)
  assert.equal(f.store.list().length,0)
})
