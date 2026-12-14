import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createApi} from '../src/lib/api.ts'
import {SignupStore} from '../src/features/session/signup.ts'
const json=body=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}})

test('Google capability is independent and Google initiation uses bounded same-origin empty JSON',async()=>{
 let sent
 const api=createApi(async(path,init)=>{sent={path,...init};return json(path.endsWith('/options')?{email_signup_enabled:false,google_signup_enabled:true}:{authorization_url:'https://issuer.example/authorize'})})
 assert.deepEqual(await api.authOptions(),{email_signup_enabled:false,google_signup_enabled:true})
 assert.deepEqual(await api.google(),{authorization_url:'https://issuer.example/authorize'})
 assert.equal(sent.path,'/api/v1/auth/google');assert.equal(sent.method,'POST');assert.equal(sent.body,'{}');assert.equal(sent.credentials,'same-origin');assert.equal(sent.redirect,'error')
})

test('Google store deduplicates initiation and fences late navigation after cancellation',async()=>{
 let resolve,signal,posts=0;const navigated=[]
 const api={authOptions:async()=>({email_signup_enabled:false,google_signup_enabled:true}),register:async()=>{throw Error('wrong method')},google:s=>{posts++;signal=s;return new Promise(r=>{resolve=r})}}
 const store=new SignupStore(api,{navigate:v=>navigated.push(v)})
 await store.load();const first=store.google();await store.google();assert.equal(posts,1)
 store.cancel();assert.equal(signal.aborted,true);resolve({authorization_url:'https://issuer.example/a'});await first;assert.deepEqual(navigated,[])
})
