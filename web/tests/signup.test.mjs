import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ApiError} from '../src/lib/api.ts'
const enabled={email_signup_enabled:true,google_signup_enabled:false}

test('registration404 revokes stale enabled capability until an explicit successful recheck',async()=>{
 let posts=0,checks=0
 const {store}=await setup({authOptions:async()=>{checks++;return enabled},register:async()=>{posts++;throw new ApiError('not_found','Missing',{status:404})}})
 await store.load();await store.register()
 assert.equal(store.getSnapshot().status,'unavailable')
 assert.equal(store.getSnapshot().options,null)
 await store.register();assert.equal(posts,1)
 await store.load();assert.equal(checks,2);assert.equal(store.getSnapshot().status,'ready')
 await store.register();assert.equal(posts,2)
})
test('missing capability is calm unavailable while transport failure remains an actionable error',async()=>{
 const missing=await setup({authOptions:async()=>{throw new ApiError('not_found','Missing',{status:404})}})
 await missing.store.load();assert.equal(missing.store.getSnapshot().status,'unavailable')
 const offline=await setup({authOptions:async()=>{throw new ApiError('network','Check your connection.')}})
 await offline.store.load();assert.equal(offline.store.getSnapshot().status,'error')
})

const url='https://identity.example.test/authorize?state=public-fixture'
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function setup(overrides={},options={}){
 const {SignupStore}=await import('../src/features/session/signup.ts')
 const navigations=[]
 const store=new SignupStore({authOptions:async()=>enabled,register:async()=>({authorization_url:url}),...overrides},{navigate:u=>navigations.push(u),...options})
 return {store,navigations}
}
test('signup remains unavailable until authoritative email capability is loaded',async()=>{
 let posts=0;const {store}=await setup({authOptions:async()=>({...enabled,email_signup_enabled:false}),register:async()=>{posts++;return {authorization_url:url}}})
 await store.register();assert.equal(posts,0)
 await store.load();assert.equal(store.getSnapshot().status,'unavailable')
 await store.register();assert.equal(posts,0)
})
test('signup coalesces duplicate email clicks and performs one full-document navigation',async()=>{
 const gate=deferred();let posts=0;const {store,navigations}=await setup({register:()=>{posts++;return gate.promise}})
 await store.load();assert.equal(store.getSnapshot().status,'ready')
 const a=store.register(),b=store.register();assert.equal(store.getSnapshot().status,'submitting');assert.equal(posts,1)
 gate.resolve({authorization_url:url});await Promise.all([a,b]);await store.register()
 assert.deepEqual(navigations,[url]);assert.equal(posts,1);assert.equal(store.getSnapshot().status,'redirecting')
})
test('cancel fences a late registration result and preserves a deliberate retry',async()=>{
 const gate=deferred();let signal,posts=0
 const {store,navigations}=await setup({register:s=>{posts++;signal=s;return posts===1?gate.promise:Promise.resolve({authorization_url:url})}})
 await store.load();const pending=store.register();store.cancel();assert.equal(signal.aborted,true);assert.equal(store.getSnapshot().status,'ready')
 gate.resolve({authorization_url:url});await pending;assert.deepEqual(navigations,[])
 await store.register();assert.equal(posts,2);assert.deepEqual(navigations,[url])
})
test('cleanup and setup restore option checks without detached subscriptions or stale state',async()=>{
 const gate=deferred();let calls=0,oldSignal
 const {store}=await setup({authOptions:s=>{calls++;if(calls===1){oldSignal=s;return gate.promise}return Promise.resolve(enabled)}})
 const statuses=[];const unsubscribe=store.subscribe(()=>statuses.push(store.getSnapshot().status))
 const old=store.load();store.stop();assert.equal(oldSignal.aborted,true)
 await store.load();gate.resolve({...enabled,email_signup_enabled:false});await old
 assert.equal(store.getSnapshot().status,'ready');assert.ok(statuses.includes('ready'));unsubscribe();store.stop()
})
test('unmount or account restoration cannot navigate from a late rejected registration',async()=>{
 const gate=deferred();const {store,navigations}=await setup({register:()=>gate.promise})
 await store.load();const pending=store.register();store.stop();await store.load()
 gate.reject(new ApiError('service','Unavailable',{status:503}));await pending
 assert.equal(store.getSnapshot().status,'ready');assert.deepEqual(navigations,[])
})
test('signup unavailable never reports success and availability may be explicitly retried',async()=>{
 let fail=true;const {store,navigations}=await setup({register:async()=>{if(fail)throw new ApiError('service','Unavailable',{status:503,code:'signup_unavailable'});return {authorization_url:url}}})
 await store.load();await store.register();assert.equal(store.getSnapshot().status,'unavailable');assert.deepEqual(navigations,[])
 await store.load();fail=false;await store.register();assert.deepEqual(navigations,[url])
})
test('registration Retry-After blocks duplicate retries until the deadline and never auto-submits',async()=>{
 let now=1000,posts=0
 const {store,navigations}=await setup({register:async()=>{if(++posts===1)throw new ApiError('rate_limited','Wait',{status:429,retryAt:6000});return {authorization_url:url}}},{now:()=>now})
 await store.load();await store.register();await store.register();assert.equal(posts,1);assert.equal(store.getSnapshot().error.retryAt,6000)
 now=6001;assert.deepEqual(navigations,[]);await store.register();assert.equal(posts,2);assert.deepEqual(navigations,[url])
})
test('options failures honor Retry-After and remain separate from signed-out success',async()=>{
 let now=1000,calls=0;const {store}=await setup({authOptions:async()=>{if(++calls===1)throw new ApiError('service','Unavailable',{status:503,retryAt:4000});return enabled}},{now:()=>now})
 await store.load();assert.equal(store.getSnapshot().status,'error');await store.load();assert.equal(calls,1)
 now=4001;await store.load();assert.equal(store.getSnapshot().status,'ready')
})
test('missing signup backend has a signup-specific recoverable error, not a workspace error',async()=>{
 const {store,navigations}=await setup({authOptions:async()=>{throw new ApiError('not_found','This workspace is no longer available.',{status:404})}})
 await store.load();assert.match(store.getSnapshot().error.message,/signup/i);assert.doesNotMatch(store.getSnapshot().error.message,/workspace/i)
 await store.register();assert.deepEqual(navigations,[])
})
