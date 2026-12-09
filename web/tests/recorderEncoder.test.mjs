import assert from 'node:assert/strict'
import {test} from 'node:test'
const mod=await import('../src/features/recorder/encoder.ts').catch(()=>({}))
test('encoder rejects unbounded frame batches before loading WASM',async()=>{
 assert.equal(typeof mod.LocalEncoder,'function','local FFmpeg encoder is missing')
 const encoder=new mod.LocalEncoder()
 await assert.rejects(encoder.batch('fast',Array.from({length:21},()=>new Uint8Array(1)),640,360),/batch|limit/i)
 encoder.close()
})
