import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mediaTransport} from '../src/features/recorder/transport.ts'
test('media JSON responses are bounded before parsing',async()=>{
 const original=globalThis.fetch
 try{
  globalThis.fetch=async()=>new Response('"'+ 'x'.repeat(100000)+'"',{headers:{'Content-Type':'application/json'}})
  await assert.rejects(mediaTransport().request('/api/v1/me/signing-keys'),/limit|large|unexpected/i)
 }finally{globalThis.fetch=original}
})
