import assert from 'node:assert/strict'
import {test} from 'node:test'
import {recorderFixture} from './support/recorder-fixture.mjs'
import {localRepository} from '../src/features/recorder/storage.ts'
import {newIdentity,sealArtifact} from '../src/features/recorder/crypto.ts'
test('server-only history entry decrypts with this device key without inventing a local artifact index',async t=>{
 const f=recorderFixture(),keys=await newIdentity(),plain=Uint8Array.of(1,2,3,4)
 const record={accountId:f.record.accountId,workspaceId:f.record.workspaceId,id:crypto.randomUUID(),workspaceName:'Authorized workspace'}
 const sealed=await sealArtifact(plain,{purpose:'final'},{account_id:record.accountId,workspace_id:record.workspaceId,recording_id:record.id,artifact:'fast'},keys)
 t.mock.method(localRepository,'identity',async()=>keys)
 t.mock.method(globalThis,'fetch',async path=>String(path).endsWith('/encryption')?new Response(JSON.stringify({state:'ready',verification:'ciphertext_signature',encryption:sealed.descriptor,public_key:keys.publicKey}),{headers:{'Content-Type':'application/json'}}):new Response(sealed.bytes,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(sealed.bytes.length)}}))
 let blob
 t.mock.method(URL,'createObjectURL',value=>{blob=value;return 'blob:controlled'})
 t.mock.method(URL,'revokeObjectURL',()=>{})
 await f.service.playback({record},'fast',true)
 assert.equal(f.service.getSnapshot().playback?.recordingId,record.id)
 assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),plain)
 f.service.closePlayback();assert.equal(f.service.getSnapshot().playback,null)
})
