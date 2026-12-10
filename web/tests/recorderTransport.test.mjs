import assert from 'node:assert/strict'
import {test} from 'node:test'
const api=await import('../src/features/recorder/transport.ts').catch(()=>({}))
test('media transport resumes at authoritative server offset without duplicate bytes',async()=>{
 assert.equal(typeof api.uploadFinal,'function','encrypted upload integration is missing')
 let offset=2,complete=0,writes=0
 const file={descriptor:{artifact_id:crypto.randomUUID()},bytes:new Uint8Array([1,2,3,4])}
 const output={file:{},state:'saved',chunkRequests:{},completeId:crypto.randomUUID()}
 const r={id:crypto.randomUUID(),workspaceId:crypto.randomUUID(),accountId:crypto.randomUUID(),admitted:true,business:true,finals:{fast:output}}
 const fake={async request(path,method,body,headers){
  if(path.endsWith('encrypted-uploads'))return {id:crypto.randomUUID(),generation:1,chunk_bytes:2}
  if(path.includes('/chunks/')){writes++;assert.equal(Number(path.split('/').at(-1)),2);assert.deepEqual([...body],[3,4]);assert.ok(headers['X-Upload-Request-ID']);offset=4;return}
  if(path.endsWith('/complete')){complete++;return}
  return {received_bytes:offset,state:complete?'ready':'uploading',generation:1,representation:'encrypted_v1',verification:complete?'ciphertext_signature':'pending'}
 }}
 let saves=0
 await api.uploadFinal(r,'fast',file,fake,async()=>{saves++})
 assert.equal(writes,1);assert.equal(complete,1);assert.equal(output.state,'received');assert.ok(saves>=3)
})
test('personal or unadmitted company recordings never issue upload requests',async()=>{
 assert.equal(typeof api.uploadFinal,'function')
 for(const business of [false,true])await assert.rejects(api.uploadFinal({business,admitted:false},'fast',{}, {request:()=>assert.fail('must not upload')},async()=>{}),/admi|personal/i)
})

test('lost chunk acknowledgement retries identical persisted operation rather than charging bytes twice',async()=>{
 const {ApiError}=await import('../src/lib/api.ts')
 const file={descriptor:{artifact_id:crypto.randomUUID()},bytes:Uint8Array.of(1,2)}
 const output={file:{},state:'saved',chunkRequests:{},completeId:crypto.randomUUID()}
 const r={id:crypto.randomUUID(),workspaceId:crypto.randomUUID(),accountId:crypto.randomUUID(),admitted:true,business:true,finals:{fast:output}}
 let offset=0,attempts=0,firstID,complete=false
 const fake={async request(path,method,body,headers){
  if(path.endsWith('encrypted-uploads'))return {id:crypto.randomUUID(),generation:1,chunk_bytes:2}
  if(path.includes('/chunks/')){attempts++;if(!firstID)firstID=headers['X-Upload-Request-ID'];assert.equal(headers['X-Upload-Request-ID'],firstID);offset=2;if(attempts===1)throw new ApiError('network','Controlled acknowledgement loss');return}
  if(path.endsWith('/complete')){complete=true;return}
  return {received_bytes:offset,generation:1,state:complete?'ready':'uploading',representation:'encrypted_v1',verification:complete?'ciphertext_signature':'pending'}
 }}
 await api.uploadFinal(r,'fast',file,fake,async()=>{})
 assert.equal(attempts,2);assert.equal(offset,2);assert.equal(output.state,'received')
})
test('ciphertext body wait has a deadline and cancels a stalled reader',async()=>{
 let cancelled=false
 const response=new Response(new ReadableStream({cancel(){cancelled=true}}))
 const pending=api.readCiphertext(response,1024,{timeoutMs:20})
 let timer
 try{await assert.rejects(Promise.race([pending,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Missing ciphertext deadline')),150)})]),/timed out/i);assert.equal(cancelled,true)}
 finally{clearTimeout(timer);await response.body?.cancel().catch(()=>{})}
})

test('ciphertext body wait is cancelled with its playback context',async()=>{
 let cancelled=false
 const controller=new AbortController(),response=new Response(new ReadableStream({cancel(){cancelled=true}}))
 const pending=api.readCiphertext(response,1024,{signal:controller.signal,timeoutMs:100})
 controller.abort()
 let timer
 try{await assert.rejects(Promise.race([pending,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Missing playback cancellation')),150)})]),{name:'AbortError'});assert.equal(cancelled,true)}
 finally{clearTimeout(timer);await response.body?.cancel().catch(()=>{})}
})

test('retired upload generation fails closed and retains local artifact',async()=>{
 const output={file:{id:'retained-local-artifact'},state:'saved',chunkRequests:{},completeId:crypto.randomUUID(),uploadId:crypto.randomUUID(),chunkBytes:2}
 const r={id:crypto.randomUUID(),workspaceId:crypto.randomUUID(),accountId:crypto.randomUUID(),admitted:true,business:true,finals:{fast:output}}
 await assert.rejects(api.uploadFinal(r,'fast',{bytes:Uint8Array.of(1,2)}, {request:async()=>({generation:2,representation:'encrypted_v1'})},async()=>{}),/replaced|cancelled/)
 assert.equal(output.file.id,'retained-local-artifact');assert.equal(output.state,'attention')
})
