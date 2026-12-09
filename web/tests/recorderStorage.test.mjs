import assert from 'node:assert/strict'
import {test} from 'node:test'
import {newIdentity,sealArtifact,pack,unpack,openArtifact} from '../src/features/recorder/crypto.ts'
test('encrypted local package preserves exact bytes and refuses truncated/tampered headers',async()=>{
 const keys=await newIdentity(),binding={account_id:crypto.randomUUID(),workspace_id:crypto.randomUUID(),recording_id:crypto.randomUUID(),artifact:'fast'}
 const file=await sealArtifact(new TextEncoder().encode('durable segment'),{purpose:'sample'},binding,keys)
 const serialized=pack(file),restored=await unpack(serialized)
 assert.deepEqual((await openArtifact(restored.descriptor,restored.bytes,keys,binding)).bytes,new TextEncoder().encode('durable segment'))
 await assert.rejects(unpack(serialized.slice(0,7)))
 const bytes=new Uint8Array(await serialized.arrayBuffer());bytes[0]^=1
 await assert.rejects(unpack(new Blob([bytes])))
})
