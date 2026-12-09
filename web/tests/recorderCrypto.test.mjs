import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
const api = await import('../src/features/recorder/crypto.ts').catch(() => ({}))
const vector=JSON.parse(await readFile(new URL('../../server/internal/encryptedmedia/testdata/v1.json',import.meta.url),'utf8'))
test('recorder crypto consumes existing backend golden transcript, signature and client decryption',async()=>{
 assert.equal(typeof api.openArtifact,'function','recorder authenticated client crypto is missing')
 const wrapping=await crypto.subtle.importKey('raw',api.unhex(vector.public_test_wrapping_key_hex),'AES-GCM',false,['encrypt','decrypt'])
 const keys={wrapping,id:vector.descriptor.key_envelopes[0].wrapping_key_id,publicKey:vector.public_key}
 assert.equal(api.hex(api.context(vector.descriptor)),vector.context_hex)
 assert.equal(api.hex(api.signatureBytes(vector.descriptor)),vector.signature_bytes_hex)
 const result=await api.openArtifact(vector.descriptor,api.unb64(vector.ciphertext),keys,vector.descriptor)
 assert.equal(api.hex(result.bytes),vector.plaintext_hex)
 assert.equal(api.hex(result.metadata),vector.metadata_plaintext_hex)
})
test('fresh artifact roundtrip rejects context, signature, ciphertext and envelope alteration',async()=>{
 assert.equal(typeof api.sealArtifact,'function','recorder artifact sealing is missing')
 const keys=await api.newIdentity()
 const binding={account_id:crypto.randomUUID(),workspace_id:crypto.randomUUID(),recording_id:crypto.randomUUID(),artifact:'fast'}
 const bytes=crypto.getRandomValues(new Uint8Array(100)), metadata={purpose:'final',duration:2}
 const file=await api.sealArtifact(bytes,metadata,binding,keys)
 const opened=await api.openArtifact(file.descriptor,file.bytes,keys,binding)
 assert.deepEqual(opened.bytes,bytes)
 assert.deepEqual(JSON.parse(new TextDecoder().decode(opened.metadata)),metadata)
 for(const field of ['account_id','workspace_id','recording_id','artifact_id']){
  await assert.rejects(api.openArtifact({...file.descriptor,[field]:crypto.randomUUID()},file.bytes,keys,binding))
 }
 const changed=file.bytes.slice();changed[0]^=1
 await assert.rejects(api.openArtifact(file.descriptor,changed,keys,binding))
 const second=await api.sealArtifact(bytes,metadata,binding,keys)
 assert.notEqual(file.descriptor.nonce_prefix,second.descriptor.nonce_prefix)
 assert.notEqual(file.descriptor.artifact_id,second.descriptor.artifact_id)
 assert.equal(keys.privateKey.extractable,false)
 assert.equal(keys.wrapping.extractable,false)
})
