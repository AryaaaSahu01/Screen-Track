import assert from 'node:assert/strict'
import {test} from 'node:test'
const mod=await import('../src/features/recorder/engine.ts').catch(()=>({}))
function fixture(options={}){
 let now=0,closed=false,commits=0
 const files=new Map(),repo={async write(r,d,k,b,p){if(options.failWrite)throw Error('disk full');const id=crypto.randomUUID();files.set(id,b.slice());return {id,artifact:k,bytes:b.length,purpose:p}},async save(){commits++},async read(r,d,ref){return files.get(ref.id).slice()}}
 const encoder={async batch(kind,frames){if(options.failFast&&kind==='fast')throw Error('encoder failed');return Uint8Array.of(frames.length)},async concat(parts){return Uint8Array.of(parts.length)},close(){}}
 const r={id:crypto.randomUUID(),accountId:crypto.randomUUID(),workspaceId:crypto.randomUUID(),workspaceName:'Pinned',business:false,mode:'both',quality:'standard',destination:'Fixture',createdAt:new Date().toISOString(),phase:'capturing',activeMs:0,lastWall:0,width:640,height:360,accepted:{fast:0,screenshots:0},missed:{fast:0,screenshots:0},pending:{fast:[],screenshots:[]},parts:{fast:[],screenshots:[]},finals:{},bytes:0,encodingMs:0,admitted:false,maxActiveMs:1800000,serverFinalized:false}
 return {r,repo,encoder,now:n=>{now=n},get commits(){return commits},get closed(){return closed},ports:{repo,encoder,now:()=>now,wall:()=>now,frame:async()=>({bytes:Uint8Array.of(1,2,3),width:640,height:360}),stopSource:()=>{closed=true}}}
}
test('persistent engine commits before acceptance, pause excludes time, Stop is end-exclusive',async()=>{
 assert.equal(typeof mod.RecorderEngine,'function','persistent recording engine is missing')
 const f=fixture(),engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();assert.equal(f.r.accepted.fast,1);assert.ok(f.commits>0)
 f.now(1000);await engine.tick();assert.equal(f.r.accepted.fast,1)
 f.now(1001);await engine.tick();engine.pause()
 f.now(50000);await engine.tick();assert.equal(f.r.accepted.fast,2)
 engine.resume();f.now(50999);await engine.stop()
 assert.equal(f.r.activeMs,2000);assert.equal(f.r.accepted.fast,2)
 assert.equal(f.r.accepted.screenshots,1);assert.ok(f.closed);assert.equal(f.r.finals.fast.duration,0.066667)
})
test('storage failure pauses without accepting unsaved samples; missed slots stay honest',async()=>{
 assert.equal(typeof mod.RecorderEngine,'function')
 const f=fixture({failWrite:true}),engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();assert.equal(f.r.accepted.fast,0);assert.equal(f.r.phase,'paused')
})
test('Both independent encoder failure retains other final and committed inputs',async()=>{
 assert.equal(typeof mod.RecorderEngine,'function')
 const f=fixture({failFast:true}),engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();f.now(60000);await engine.stop()
 assert.equal(f.r.finals.fast,undefined);assert.ok(f.r.finals.screenshots);assert.ok(f.r.pending.fast.length);assert.equal(f.r.phase,'attention')
})
test('a final file whose manifest commit fails is never reported saved; Both retains its other output',async()=>{
 const f=fixture(),save=f.repo.save
 f.repo.save=async r=>{if(r.finals.fast&&!r.finals.screenshots)throw Error('manifest disk full');await save(r)}
 const engine=new mod.RecorderEngine(f.r,{label:'Selected folder',directory:null},f.ports)
 engine.start();await engine.tick();f.now(1000);await engine.stop()
 assert.equal(f.r.finals.fast,undefined)
 assert.ok(f.r.finals.screenshots)
 assert.equal(f.r.phase,'attention')
 assert.match(f.r.error,/manifest disk full/)
})

test('large delayed clock jump records missed slots rather than fabricated frames',async()=>{
 assert.equal(typeof mod.RecorderEngine,'function')
 const f=fixture(),engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();f.now(65000);await engine.tick();assert.equal(f.r.accepted.fast,2);assert.equal(f.r.missed.fast,63)
})

test('queue admission pauses before a bounded backlog can grow',async()=>{
 const f=fixture(),engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 f.r.pending.fast=Array.from({length:20},()=>({id:crypto.randomUUID(),artifact:'fast',bytes:3,purpose:'sample'}))
 engine.start();await engine.tick();assert.equal(f.r.phase,'paused');assert.equal(f.r.accepted.fast,0);assert.equal(f.r.pending.fast.length,20)
})
test('cancelling final processing retains encrypted inputs and existing independent artifact',async()=>{
 const f=fixture();let rejectEncode
 f.encoder.batch=async()=>new Promise((resolve,reject)=>{rejectEncode=reject})
 f.encoder.close=()=>{rejectEncode?.(Error('Cancelled by user'))}
 const engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();f.now(1000)
 const stopping=engine.stop()
 for(let i=0;i<50&&!rejectEncode;i++)await Promise.resolve()
 assert.equal(typeof engine.cancel,'function','bounded processing cancellation is missing')
 engine.cancel();await stopping
 assert.ok(f.r.pending.fast.length);assert.equal(f.r.phase,'attention');assert.ok(f.closed)
})

test('unsaved due samples count as missed for both outputs',async()=>{
 const f=fixture({failWrite:true}),engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();assert.equal(f.r.missed.fast,1);assert.equal(f.r.missed.screenshots,1)
})
test('reaching the admission limit never reports more active time than reserved',async()=>{
 const f=fixture();f.r.maxActiveMs=1000
 const engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();await engine.tick();f.now(1050);await engine.tick()
 assert.equal(f.r.activeMs,1000);await engine.stop();assert.equal(f.r.activeMs,1000)
})

test('large valid samples are encoded in byte-bounded batches instead of a permanently failing ten-frame batch',async()=>{
 const f=fixture();f.r.mode='fast';f.r.activeMs=10000;f.r.accepted.fast=10
 for(let i=0;i<10;i++)f.r.pending.fast.push(await f.repo.write(f.r,null,'fast',new Uint8Array(3*1024*1024),'sample'))
 let batchBytes=0
 f.encoder.batch=async(kind,frames)=>{batchBytes=frames.reduce((n,b)=>n+b.length,0);assert.ok(batchBytes<=16*1024*1024);return Uint8Array.of(frames.length)}
 const engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();f.now(1);await engine.tick()
 assert.equal(f.r.phase,'capturing');assert.ok(batchBytes>0&&batchBytes<=16*1024*1024);assert.equal(f.r.parts.fast.length,1)
 assert.equal(f.r.pending.fast.length,6)
})

test('encoded part budget pauses before accepting further recording data',async()=>{
 const f=fixture();f.r.mode='fast';f.r.activeMs=10000
 for(let i=0;i<10;i++)f.r.pending.fast.push(await f.repo.write(f.r,null,'fast',Uint8Array.of(1),'sample'))
 f.r.accepted.fast=10
 f.encoder.batch=async()=>new Uint8Array(65*1024*1024)
 const engine=new mod.RecorderEngine(f.r,{label:'Fixture',directory:null},f.ports)
 engine.start();f.now(1);await engine.tick()
 assert.equal(f.r.phase,'paused');assert.throws(()=>engine.resume(),/size|limit|Stop/)
})
