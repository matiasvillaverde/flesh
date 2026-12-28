import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { root } from '../host/engine.mjs'

// Smoke the same executable a person launches. Keep the ephemeral URL out of output.
async function launch(directory, demo, exercise) {
  const child = spawn(join(root,'flesh'),demo ? ['demo'] : [],{ cwd:'/',
    env:{PATH:process.env.PATH,TMPDIR:directory,FLESH_HOME:join(directory,'profile')},
    stdio:['ignore','pipe','pipe'] })
  const closing = once(child,'close')
  const timer = setTimeout(()=>child.kill('SIGKILL'),15000)
  try {
    let banner = ''
    for await (const part of child.stdout.iterator({destroyOnReturn:false})) {
      banner += part
      if (banner.includes('Ctrl+C')) break
    }
    const match = /Open (http:\/\/127\.0\.0\.1:\d+)\/#([a-f0-9]{64})\n/.exec(banner)
    assert.ok(match,'Expected a private loopback session')
    const post = async (op,body={}) => fetch(match[1]+'/api/'+op,{ method:'POST',
      headers:{'Content-Type':'application/json',Origin:match[1],Authorization:'Bearer '+match[2]},
      body:JSON.stringify(body),signal:AbortSignal.timeout(3500) })
    await exercise(post)
  } finally {
    child.kill('SIGTERM')
    const [exit,signal] = await closing
    clearTimeout(timer)
    assert.equal(signal,null)
    assert.equal(exit,0)
  }
}

test('demo uses temporary examples, blocks account access and removes its data on exit', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'flesh-launch-'))
  t.after(()=>rmSync(dir,{recursive:true}))
  await launch(dir,true,async post=>{
    const state=await (await post('state')).json()
    assert.equal(state.demo,true)
    assert.equal(state.agenda.length,3)
    assert.equal(state.reviews.length,1)
    assert.equal((await post('account/start')).status,404)
    assert.equal(existsSync(join(dir,'profile')),false)
  })
  assert.deepEqual(readdirSync(dir),[])
})

test('personal mode starts empty and reopens only a reviewed entry after shutdown',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'flesh-launch-'))
  t.after(()=>rmSync(dir,{recursive:true}))
  await launch(dir,false,async post=>{
    const state=await (await post('state')).json()
    assert.equal(state.demo,false)
    assert.deepEqual(state.entries,[])
    const {id,digest}=await (await post('propose',{op:'create',entry:{kind:'task',title:'Return umbrella'}})).json()
    assert.equal((await post('review',{id,digest,accept:true})).status,200)
  })
  await launch(dir,false,async post=>{
    const state=await (await post('state')).json()
    assert.deepEqual(state.entries.map(e=>e.title),['Return umbrella'])
    assert.equal(state.reviews.length,0)
    assert.equal(state.chatgpt.active,null)
  })
})
