import assert from 'node:assert/strict'
import {test} from 'node:test'
import {HistoryStore} from '../src/features/history/history.ts'
import {ApiError} from '../src/lib/api.ts'
const account='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222'
const scope=(extra={})=>({accountId:account,workspace:{id,kind:'business',time_zone:'UTC'},month:'2024-02',date:null,recent:false,...extra})
const row=(key='33333333-3333-4333-8333-333333333333')=>({id:key,workspace_id:id,account_id:account,mode:'both',status:'local_finalized',active_ms:1000,started_at:'2024-02-01T00:00:00Z'})
const calendar={month:'2024-02',time_zone:'UTC',days:[]}
test('business loads one page plus calendar, Load more is explicit, and duplicate rows are deduplicated',async()=>{
 const calls=[];const store=new HistoryStore({recordings:async(w,filter)=>{calls.push(filter);return calls.length===1?{items:[row()],next_cursor:'next'}:{items:[row(),row('44444444-4444-4444-8444-444444444444')]}},calendar:async()=>calendar})
 await store.configure(scope());assert.equal(calls.length,1);assert.equal(store.getSnapshot().page.items.length,1)
 await store.loadMore();assert.equal(calls.length,2);assert.equal(store.getSnapshot().page.items.length,2);assert.equal(calls[1].cursor,'next')
})
test('late account/workspace/calendar/detail replies cannot publish into the new scope',async()=>{
 let resolve;const pending=new Promise(r=>{resolve=r})
 const store=new HistoryStore({recordings:async()=>pending,calendar:async()=>pending,recording:async()=>pending})
 const first=store.configure(scope());const detail=store.open('33333333-3333-4333-8333-333333333333')
 await store.configure(scope({accountId:'other',workspace:{id:'other',kind:'personal',time_zone:'UTC'}}))
 resolve({items:[row()],...calendar});await Promise.all([first,detail])
 assert.equal(store.getSnapshot().scope.accountId,'other');assert.deepEqual(store.getSnapshot().page.items,[]);assert.equal(store.getSnapshot().detail.item,null)
})
test('personal scope makes no server requests; 401 clears caches and expires exactly once',async()=>{
 let expired=0,calls=0
 const store=new HistoryStore({recordings:async()=>{calls++;throw new ApiError('unauthenticated','Expired',{status:401})},calendar:async()=>{throw new ApiError('unauthenticated','Expired',{status:401})}},{onExpired:()=>expired++})
 await store.configure(scope({workspace:{id,kind:'personal',time_zone:'UTC'}}));assert.equal(calls,0)
 await store.configure(scope());assert.equal(expired,1);assert.equal(store.getSnapshot().scope,null);assert.deepEqual(store.getSnapshot().page.items,[])
})
test('denial and Retry-After remain errors; looping pagination cannot crawl history',async()=>{
 const limit=new ApiError('rate_limited','Wait',{status:429,retryAt:12345})
 const denied=new HistoryStore({recordings:async()=>{throw limit},calendar:async()=>calendar})
 await denied.configure(scope());assert.equal(denied.getSnapshot().page.error,limit)
 const loop=new HistoryStore({recordings:async()=>({items:[row()],next_cursor:'same'}),calendar:async()=>calendar})
 await loop.configure(scope());await loop.loadMore();assert.equal(loop.getSnapshot().page.status,'error');assert.equal(loop.getSnapshot().page.items.length,1)
})
