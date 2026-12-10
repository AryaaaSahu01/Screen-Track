import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRecordingApi} from '../src/features/history/api.ts'
import {createApi,ApiError} from '../src/lib/api.ts'
import {SummaryStore,personalTotal} from '../src/features/history/summary.ts'
const pending=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const entry=(id,extra={})=>({record:{id,accountId:'a',workspaceId:'personal',business:false,phase:'saved',activeMs:1000,finals:{fast:{frames:1,duration:1/30,file:{bytes:20}},screenshots:{frames:1,duration:.5,file:{bytes:20}}},...extra}})
test('summary exact same-origin path accepts only a nonnegative safe integer',async()=>{
 let value={visible_business_sessions:12},path
 const api=createRecordingApi(createApi(async p=>{path=p;return Response.json(value)}))
 assert.equal(await api.summary(),12);assert.equal(path,'/api/v1/recordings/summary')
 for(const n of [-1,1.1,Number.MAX_SAFE_INTEGER+1,'12',null]){value={visible_business_sessions:n};await assert.rejects(api.summary())}
})
test('personal lifetime total is current-account profile personal completedLocal, Both once, no month or selected workspace',()=>{
 const a=entry('a'),b=entry('b',{phase:'attention'})
 assert.equal(personalTotal([a,a,b,entry('c',{business:true}),entry('d',{accountId:'other'}),entry('e',{finals:{}}),entry('f',{activeMs:0}),entry('g',{phase:'capturing'})],'a'),2)
 assert.equal(personalTotal([a,b],'other'),0)
})
test('summary account changes abort and fence old success/error; failed refresh is not zero',async()=>{
 const old=pending(),fresh=pending();let n=0,signal
 const store=new SummaryStore({summary:async s=>{signal=s;return ++n===1?old.promise:fresh.promise}})
 const first=store.configure('a');const previous=signal;const second=store.configure('b');assert.equal(previous.aborted,true)
 old.resolve(99);await first;assert.equal(store.getSnapshot().accountId,'b');assert.equal(store.getSnapshot().count,null)
 fresh.reject(new ApiError('network','Unavailable'));await second;assert.equal(store.getSnapshot().status,'error');assert.equal(store.getSnapshot().count,null)
})
test('summary effect replay survives stop, fresh count refresh and401 clear once',async()=>{
 let fail=false,expired=0,events=0;const store=new SummaryStore({summary:async()=>{if(fail)throw new ApiError('unauthenticated','Expired',{status:401});return 7}},()=>expired++)
 const unsubscribe=store.subscribe(()=>events++);await store.configure('a');store.stop();const before=events;await store.configure('a');assert.equal(store.getSnapshot().count,7);assert.ok(events>before)
 fail=true;await store.refresh();assert.equal(expired,1);assert.equal(store.getSnapshot().accountId,null);assert.equal(store.getSnapshot().count,null);unsubscribe();store.stop()
})

test('explicit/focus refresh honors Retry-After rather than bypassing the error action delay',async()=>{
 let calls=0;const store=new SummaryStore({summary:async()=>{calls++;throw new ApiError('rate_limited','Wait',{status:429,retryAt:Date.now()+60000})}})
 await store.configure('a');await store.refresh();assert.equal(calls,1);assert.equal(store.getSnapshot().status,'error');store.stop()
})
