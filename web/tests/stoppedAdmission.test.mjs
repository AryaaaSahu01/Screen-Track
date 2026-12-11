import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFile} from 'node:fs/promises'
import {stoppedBytes} from '../src/features/recorder/stopped.ts'
import {hex,unb64} from '../src/features/recorder/crypto.ts'
const vector=JSON.parse(await readFile(new URL('../../server/internal/encryptedmedia/testdata/stopped-v1.json',import.meta.url),'utf8'))
test('stopped admission golden transcript and Ed25519 signature agree across Go and browser-compatible WebCrypto',async()=>{
 const bytes=stoppedBytes(vector.claim);assert.equal(hex(bytes),vector.transcript_hex)
 const key=await crypto.subtle.importKey('jwk',vector.public_key,'Ed25519',false,['verify'])
 assert.ok(await crypto.subtle.verify('Ed25519',key,unb64(vector.signature),bytes))
 for(const change of [{account_id:crypto.randomUUID()},{workspace_id:crypto.randomUUID()},{recording_id:crypto.randomUUID()},{request_id:crypto.randomUUID()},{mode:'fast'},{active_ms:59999},{client_stopped_at_ms:1893456060001}])assert.equal(await crypto.subtle.verify('Ed25519',key,unb64(vector.signature),stoppedBytes({...vector.claim,...change})),false)
 assert.throws(()=>stoppedBytes({...vector.claim,active_ms:0}))
})
