import assert from 'node:assert/strict'
import {test} from 'node:test'
const api=await import('../src/features/recorder/transport.ts')
test('ciphertext download is bounded even without a Content-Length header',async()=>{
 assert.equal(typeof api.readCiphertext,'function','bounded encrypted delivery reader is missing')
 const response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(12));c.enqueue(new Uint8Array(12));c.close()}}))
 await assert.rejects(api.readCiphertext(response,16),/limit|large/i)
 assert.deepEqual(await api.readCiphertext(new Response(Uint8Array.of(1,2)),16),Uint8Array.of(1,2))
})
