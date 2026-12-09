import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mediaTransport} from '../src/features/recorder/transport.ts'
test('confirmed media401 notifies session expiry; stale aborted response cannot expire another account',async()=>{
 const original=globalThis.fetch;let expired=0
 try{
  globalThis.fetch=async()=>new Response('{"code":"unauthenticated","message":"Expired"}',{status:401,headers:{'Content-Type':'application/json'}})
  await assert.rejects(mediaTransport(undefined,()=>expired++).request('/api/v1/me/signing-keys'))
  assert.equal(expired,1,'media401 must invalidate the shell session')
  const controller=new AbortController()
  globalThis.fetch=async()=>{controller.abort();return new Response('{}',{status:401})}
  await assert.rejects(mediaTransport(controller.signal,()=>expired++).request('/api/v1/me/signing-keys'))
  assert.equal(expired,1)
 }finally{globalThis.fetch=original}
})
