import assert from 'node:assert/strict'
import {test} from 'node:test'
import {enrollIdentity} from '../src/features/recorder/transport.ts'
import {newIdentity,signerId} from '../src/features/recorder/crypto.ts'
import {ApiError} from '../src/lib/api.ts'
test('closed or previous-session enrollment challenge can renew its request once without replacing the key',async()=>{
 const keys=await newIdentity(),id=await signerId(keys);let posts=0,renewals=0,gets=0
 const fake={async request(path,method,body){
  if(method!=='POST')return {items:gets++?[{key_id:id,revoked_at:null}]:[]}
  posts++;assert.equal(body.request_id,'old-intent')
  throw new ApiError('conflict','Previous session challenge',{status:409,code:'idempotency_conflict'})
 }}
 await enrollIdentity(crypto.randomUUID(),keys,fake,'old-intent',async()=>{renewals++;return 'new-intent'})
 assert.equal(posts,1);assert.equal(renewals,1);assert.equal(await signerId(keys),id)
})
test('malformed enrollment failures never silently rotate or replace device keys',async()=>{
 const keys=await newIdentity();let renewals=0
 const fake={async request(path,method){if(method!=='POST')return {items:[]};throw new ApiError('invalid','Bad public key',{status:400})}}
 await assert.rejects(enrollIdentity(crypto.randomUUID(),keys,fake,'stable-intent',async()=>{renewals++;return 'forbidden'}))
 assert.equal(renewals,0)
})
