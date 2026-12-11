import assert from 'node:assert/strict'
import {test} from 'node:test'
import {newIdentity,sealArtifact} from '../src/features/recorder/crypto.ts'
const module=await import('../src/features/recorder/delivery.ts').catch(()=>({}))

async function fixture(){
 assert.equal(typeof module.CompanyDelivery,'function','durable company queue missing')
 const account=crypto.randomUUID(),id=crypto.randomUUID(),keys=await newIdentity(),jobs=new Map()
 const record={id,accountId:account,workspaceId:crypto.randomUUID(),business:true,mode:'both',admitted:true,serverFinalized:true,createdAt:new Date(Date.now()-2000).toISOString(),stoppedAt:new Date().toISOString(),phase:'saved',activeMs:2000,finals:{}}
 const file=await sealArtifact(Uint8Array.of(1,2,3),{}, {account_id:account,workspace_id:record.workspaceId,recording_id:id,artifact:'fast'},keys)
 record.finals.fast={file:{id:crypto.randomUUID(),purpose:'final',artifact:'fast',bytes:file.bytes.length},frames:1,duration:1/30,chunkRequests:{},completeId:crypto.randomUUID(),state:'saved'}
 let requests=0,complete=false,offset=0,offline=true
 const ports={list:async()=>[...jobs.values()].map(value=>structuredClone(value)),entry:async()=>({record,destination:{directory:null,label:'Private'}}),update:async(a,r,change)=>{const value=change(structuredClone(jobs.get(r)??{account:a,id:r,outputs:{}}));jobs.set(r,value);return structuredClone(value)},identity:async()=>keys,prepare:async()=>file,lock:async(_name,work)=>work(),changed(){},transport:()=>({async request(path,method,body){requests++;if(offline)throw new TypeError('offline');if(path.endsWith('encrypted-uploads'))return {id:crypto.randomUUID(),generation:1,chunk_bytes:1024};if(path.includes('/chunks/')){offset=body.length;return}if(path.endsWith('/complete')){complete=true;return}return {state:complete?'ready':'uploading',generation:1,representation:'encrypted_v1',verification:complete?'ciphertext_signature':'pending',received_bytes:offset}}})}
 const queue=new module.CompanyDelivery(ports);queue.session(account,true)
 return {queue,ports,record,jobs,account,keys,requests:()=>requests,online:()=>{offline=false},due:()=>{for(const job of jobs.values()){job.retryAt=0;for(const output of Object.values(job.outputs))output.retryAt=0}}}
}

test('Upload persists offline intent, reload resumes without another instruction, final-only and personal-local',async()=>{
 const f=await fixture();await f.queue.enqueue({record:f.record},'fast')
 assert.equal(f.jobs.get(f.record.id).outputs.fast.queued,true)
 await f.queue.runOnce();assert.notEqual(f.jobs.get(f.record.id).outputs.fast.progress.state,'received')
 const restored=new module.CompanyDelivery(f.ports);restored.session(f.account,true);f.online();f.due();await restored.runOnce()
 assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.state,'received')
 await assert.rejects(restored.enqueue({record:{...f.record,business:false}},'fast'),/personal/i)
 await assert.rejects(restored.enqueue({record:{...f.record,finals:{fast:{...f.record.finals.fast,file:{purpose:'part'}}}}},'fast'),/final/i)
})

test('queue progress never overwrites a newer final manifest and stable completion identity survives retries',async()=>{
 const f=await fixture();await f.queue.enqueue({record:f.record},'fast');const completion=f.jobs.get(f.record.id).outputs.fast.progress.completeId
 f.record.finals.screenshots={state:'saved',file:{id:'newer-output'},duration:.5}
 await f.queue.runOnce();f.online();f.due();await f.queue.runOnce()
 assert.equal(f.record.finals.screenshots.file.id,'newer-output')
 assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.completeId,completion)
})

test('account logout fences queued requests; resuming the same account keeps its durable intent',async()=>{
 const f=await fixture();await f.queue.enqueue({record:f.record},'fast');f.queue.session(null,false);f.online();await f.queue.runOnce();assert.equal(f.requests(),0)
 f.queue.session(f.account,true);await f.queue.runOnce();assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.state,'received')
})

test('lost stopped-admission acknowledgement preserves the signed request and counts the recording once',async()=>{
 const f=await fixture();f.record.admitted=false;f.record.serverFinalized=false
 const original=f.ports.transport;let admissions=0;const bodies=[]
 f.ports.transport=signal=>{const api=original(signal);return {async request(path,method,body,...rest){if(path.endsWith('/admit-stopped')){bodies.push(structuredClone(body));admissions++;if(admissions===1)throw new TypeError('Lost admission acknowledgement');return {recording:{id:f.record.id,account_id:f.account,workspace_id:f.record.workspaceId,mode:'both',active_ms:2000,admission_kind:'stopped'},request_id:body.claim.request_id,admitted_at:new Date().toISOString()}}return api.request(path,method,body,...rest)}}}
 await f.queue.enqueue({record:f.record},'fast');await f.queue.runOnce()
 assert.ok(f.jobs.get(f.record.id).admission.claim.request_id)
 f.online();f.due();const reopened=new module.CompanyDelivery(f.ports);reopened.session(f.account,true);await reopened.runOnce()
 assert.deepEqual(bodies[0],bodies[1]);assert.equal(f.jobs.get(f.record.id).admitted,true);assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.state,'received')
})

test('Retry-After survives repeated queue instructions and another attempt is not issued early',async()=>{
 const {ApiError}=await import('../src/lib/api.ts');const f=await fixture();let attempts=0
 f.ports.transport=()=>({request:async()=>{attempts++;throw new ApiError('unavailable','Wait',{status:429,retryAt:Date.now()+120000})}})
 await f.queue.enqueue({record:f.record},'fast');await f.queue.runOnce();const due=f.jobs.get(f.record.id).outputs.fast.retryAt
 assert.ok(due>Date.now()+110000);await f.queue.enqueue({record:f.record},'fast');await f.queue.runOnce();assert.equal(attempts,1)
})

test('two queue instances serialize remote work while duplicate enqueue remains independent from stalled network',async()=>{
 const f=await fixture();f.online();let held=false,release,entered;const stalled=new Promise(r=>{entered=r}),gate=new Promise(r=>{release=r});let chunks=0
 f.ports.lock=async(_name,work)=>{if(held)return;held=true;try{await work()}finally{held=false}}
 const original=f.ports.transport;f.ports.transport=signal=>{const api=original(signal);return {async request(path,...rest){if(path.includes('/chunks/')){chunks++;entered();await gate}return api.request(path,...rest)}}}
 const second=new module.CompanyDelivery(f.ports);second.session(f.account,true)
 await f.queue.enqueue({record:f.record},'fast');const sending=f.queue.runOnce();await stalled
 await second.enqueue({record:f.record},'fast');await second.runOnce();assert.equal(chunks,1)
 release();await sending;assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.state,'received')
})

test('a failed Both artifact does not erase or prevent the other committed artifact',async()=>{
 const f=await fixture();f.online()
 const file=await sealArtifact(Uint8Array.of(4,5,6),{}, {account_id:f.account,workspace_id:f.record.workspaceId,recording_id:f.record.id,artifact:'screenshots'},f.keys)
 f.record.finals.screenshots={...structuredClone(f.record.finals.fast),file:{id:crypto.randomUUID(),purpose:'final',artifact:'screenshots',bytes:file.bytes.length},duration:.5}
 f.ports.prepare=async(_entry,kind)=>{if(kind==='fast')throw Error('Corrupt saved fast object');return file}
 await f.queue.enqueue({record:f.record},'fast');await f.queue.enqueue({record:f.record},'screenshots');await f.queue.runOnce();await f.queue.runOnce()
 assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.state,'attention');assert.equal(f.jobs.get(f.record.id).outputs.screenshots.progress.state,'received')
})

test('resolved permanent admission failure requires explicit Upload retry and preserves its signed intent',async()=>{
 const {ApiError}=await import('../src/lib/api.ts');const f=await fixture();f.record.admitted=false;f.record.serverFinalized=false;f.online();let denied=true
 const original=f.ports.transport;f.ports.transport=signal=>{const api=original(signal);return {async request(path,method,body,...rest){if(path.endsWith('/admit-stopped')){if(denied)throw new ApiError('forbidden','Authorize this device',{status:403,code:'signing_key_inactive'});return {recording:{id:f.record.id,account_id:f.account,workspace_id:f.record.workspaceId,mode:'both',active_ms:2000,admission_kind:'stopped'},request_id:body.claim.request_id,admitted_at:new Date().toISOString()}}return api.request(path,method,body,...rest)}}}
 await f.queue.enqueue({record:f.record},'fast');await f.queue.runOnce();assert.equal(f.jobs.get(f.record.id).attention,true)
 const intent=f.jobs.get(f.record.id).admission;denied=false;f.due();await f.queue.runOnce();assert.equal(f.jobs.get(f.record.id).attention,true)
 await f.queue.enqueue({record:f.record},'fast');await f.queue.runOnce();assert.equal(f.jobs.get(f.record.id).outputs.fast.progress.state,'received');assert.deepEqual(f.jobs.get(f.record.id).admission,intent)
})
