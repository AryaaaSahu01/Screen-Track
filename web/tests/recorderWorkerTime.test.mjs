import assert from 'node:assert/strict'
import {test} from 'node:test'
import {deferred,recorderFixture,recording} from './support/recorder-fixture.mjs'
import {RecorderService} from '../src/features/recorder/service.ts'
import {localRepository} from '../src/features/recorder/storage.ts'

async function busyWorker(overrides={}){
 const f=recorderFixture(overrides),started=deferred(),release=deferred()
 f.encoder.batch=async()=>{started.resolve();await release.promise;return Uint8Array.of(1)}
 for(let i=0;i<9;i++){f.now(i?i*1000+1:0);await f.engine.tick()}
 f.now(9001);const pending=f.engine.tick();await started.promise
 return Object.assign(f,{pending,release})
}
test('production engine wiring measures encoder elapsed independently from the wake-filtered clock',async t=>{
 let raw=0
 t.mock.method(performance,'now',()=>raw)
 const f=recorderFixture(),service=new RecorderService()
 service.encoder=f.encoder;service.frame=f.ports.frame
 t.mock.method(localRepository,'write',f.repo.write);t.mock.method(localRepository,'read',f.repo.read);t.mock.method(localRepository,'save',f.repo.save)
 const engine=service.makeEngine(recording(),f.destination),started=deferred(),release=deferred()
 f.encoder.batch=async()=>{started.resolve();await release.promise;return Uint8Array.of(1)}
 engine.start()
 for(let i=0;i<9;i++){raw=i?i*1000+1:0;await engine.tick()}
 raw=9001;const pending=engine.tick();await started.promise
 raw=15001;release.resolve();await pending
 assert.equal(engine.active(),9001);assert.equal(engine.record.encodingMs,6000)
})

test('six seconds of worker wait with live timer heartbeats count as active time and encoder elapsed',async()=>{
 const f=await busyWorker()
 try{for(let now=9101;now<=15001;now+=100){f.now(now);void f.service.tick()}}
 finally{f.release.resolve();await f.pending}
 assert.equal(f.engine.active(),15001,'Worker wait with heartbeats is not sleep')
 assert.equal(f.record.encodingMs,6000,'Encoder elapsed must not use the wake-filtered clock')
 await f.engine.tick();assert.equal(f.record.accepted.fast,11);assert.equal(f.record.missed.fast,5)
})
test('a genuine heartbeat gap remains excluded while encoder elapsed is independently measured',async()=>{
 const f=await busyWorker()
 f.now(15001);f.release.resolve();await f.pending
 assert.equal(f.engine.active(),9001)
 assert.equal(f.record.encodingMs,6000)
})
test('pause/resume excludes the pause during live slow encoding',async()=>{
 const f=await busyWorker()
 for(let now=9101;now<=10001;now+=100){f.now(now);void f.engine.tick()}
 f.engine.pause()
 for(let now=10101;now<=14001;now+=100){f.now(now);void f.engine.tick()}
 f.engine.resume()
 for(let now=14101;now<=15001;now+=100){f.now(now);void f.engine.tick()}
 f.release.resolve();await f.pending
 assert.equal(f.engine.active(),11001);assert.equal(f.record.encodingMs,6000)
})
test('live slow encoding cannot increase the existing reservation cap',async()=>{
 const f=await busyWorker({maxActiveMs:10000})
 for(let now=9101;now<=15001;now+=100){f.now(now);void f.engine.tick()}
 f.release.resolve();await f.pending;await f.engine.tick()
 assert.equal(f.engine.active(),10000);assert.equal(f.record.phase,'paused')
 await f.engine.stop();assert.equal(f.record.activeMs,10000)
})
