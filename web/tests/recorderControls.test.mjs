import assert from 'node:assert/strict'
import {test} from 'node:test'
import {localRepository} from '../src/features/recorder/storage.ts'
import {deferred,recorderFixture,recording} from './support/recorder-fixture.mjs'

test('pending Upload folder work cannot publish another identity error after confirmed logout',async t=>{
 const f=recorderFixture(),permission=deferred()
 t.mock.method(localRepository,'permission',()=>permission.promise)
 const pending=f.service.upload({record:f.record,destination:f.destination},'fast')
 f.service.observeSession({status:'signed_out',reason:'logout'})
 permission.reject(Error('Old account folder error'))
 await pending
 assert.equal(f.service.getSnapshot().accountId,null)
 assert.equal(f.service.getSnapshot().error,null)
})

test('Pause is immediate while folder permission is delayed; permission is a Resume prerequisite',async t=>{
 const f=recorderFixture(),permission=deferred()
 const check=t.mock.method(localRepository,'permission',()=>permission.promise)
 const pausing=f.service.pauseResume()
 try{
  assert.equal(f.record.phase,'paused','Pause must change the clock before permission resolves')
  f.now(2000);assert.equal(f.engine.active(),0)
  assert.equal(check.mock.calls.length,0,'Pause must not ask for folder permission')
 }finally{permission.resolve();await pausing}
 const resumePermission=deferred();check.mock.mockImplementation(()=>resumePermission.promise)
 const resuming=f.service.pauseResume()
 try{await Promise.resolve();assert.equal(f.record.phase,'paused')}finally{resumePermission.resolve();await resuming}
 assert.equal(f.record.phase,'capturing')
})
test('rejected folder permission cannot leave Pause capturing',async t=>{
 const f=recorderFixture()
 t.mock.method(localRepository,'permission',async()=>{throw Error('Folder denied')})
 await f.service.pauseResume()
 assert.equal(f.record.phase,'paused')
 f.now(2500);assert.equal(f.engine.active(),0)
 await f.service.pauseResume()
 assert.equal(f.record.phase,'paused','Resume without permission must remain paused')
 assert.match(f.service.getSnapshot().error,/denied/i)
})
test('journal failure after Pause leaves the clock paused and explains the uncommitted checkpoint',async t=>{
 const f=recorderFixture()
 t.mock.method(localRepository,'permission',async()=>{})
 f.repo.save=async()=>{throw Error('Journal write failed')}
 await f.service.pauseResume()
 assert.equal(f.record.phase,'paused');f.now(3000);assert.equal(f.engine.active(),0)
 assert.match(f.record.error??'',/checkpoint|saved|journal/i)
 assert.match(f.service.getSnapshot().error,/Journal/)
 await f.service.pauseResume();assert.equal(f.record.phase,'paused')
})
test('a stopped capture cannot be resumed by a late folder-permission answer',async t=>{
 const f=recorderFixture(),gate=deferred()
 f.engine.pause();t.mock.method(localRepository,'permission',()=>gate.promise)
 const resume=f.service.pauseResume()
 const stopped=f.service.stop();gate.resolve()
 await Promise.all([resume,stopped])
 assert.notEqual(f.record.phase,'capturing');assert.equal(f.stopped,1)
})

async function stalledPlayback(t){
 const f=recorderFixture(),ready=deferred(),response=deferred()
 let signal
 t.mock.method(globalThis,'fetch',async(path,init)=>{
  signal=init.signal;ready.resolve()
  return Promise.race([response.promise,new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))])
 })
 const old=recording({accountId:f.record.accountId,business:true,finals:{fast:{file:{id:crypto.randomUUID()}}}})
 const pending=f.service.playback({record:old,destination:f.destination},'fast',true)
 await ready.promise
 return Object.assign(f,{pending,get requestSignal(){return signal},release:()=>response.resolve(new Response('{"code":"not_found","message":"Controlled end"}',{status:404}))})
}

test('a real media401 expires an unobserved service session and promptly stops its source',async t=>{
 const f=recorderFixture()
 t.mock.method(localRepository,'identity',async()=>({publicKey:{x:'trusted-device'}}))
 t.mock.method(globalThis,'fetch',async path=>String(path).endsWith('/encryption')?new Response(JSON.stringify({verification:'ciphertext_signature',state:'ready',public_key:{x:'trusted-device'}})):new Response('',{status:401}))
 const entry={record:recording({accountId:f.record.accountId,business:true,finals:{fast:{file:{id:crypto.randomUUID()}}}}),destination:f.destination}
 await f.service.playback(entry,'fast',true)
 assert.equal(f.service.getSnapshot().accountId,null);assert.equal(f.stopped,1)
 assert.equal(f.service.getSnapshot().playback,null);assert.equal(f.service.getSnapshot().playbackLoading,false)
})

test('production playback preparation does not mark capture controls busy',async t=>{
 const f=await stalledPlayback(t)
 try{assert.equal(f.service.getSnapshot().busy,false,'Unrelated server playback must not disable Pause/Stop')
  await f.service.pauseResume();assert.equal(f.record.phase,'paused')
 }finally{f.release();await f.pending}
})
test('Stop stops the source promptly and cancels a stalled older server-copy request',async t=>{
 const f=await stalledPlayback(t),save=deferred()
 f.repo.save=()=>save.promise
 const stop=f.service.stop()
 try{assert.equal(f.stopped,1);assert.equal(f.requestSignal.aborted,true,'Stop must cancel unrelated playback preparation')
 }finally{save.resolve();f.release();await Promise.all([stop,f.pending])}
})
test('closing pending playback cancels its request without logging out or changing capture',async t=>{
 const f=await stalledPlayback(t)
 try{f.service.closePlayback();assert.equal(f.requestSignal.aborted,true);assert.equal(f.record.phase,'capturing');assert.equal(f.service.getSnapshot().accountId,f.record.accountId)}
 finally{f.release();await f.pending}
})
