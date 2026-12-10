import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ManagementStore} from '../src/features/management/store.ts'
import {ApiError} from '../src/lib/api.ts'
const scope=(role='owner',view='people')=>({accountId:'a',workspace:{id:'w',kind:'business',role},view})
test('permission-driven fetches never request a forbidden directory',async()=>{
 for(const role of ['owner','coordinator','reviewer','member']){
 const called=[],store=new ManagementStore({page:async(w,k)=>{called.push(k);return {items:[]}},transfer:async()=>{throw new ApiError('not_found','None',{status:404})},usage:async()=>({})})
 await store.configure(scope(role));assert.equal(called.includes('members'),role==='owner'||role==='coordinator');assert.equal(called.includes('invitations'),role==='owner')
 store.stop()
 }
})
test('a late page from a prior account or role is discarded',async()=>{
 let resolve;const pending=new Promise(r=>resolve=r)
 const store=new ManagementStore({page:async()=>pending})
 const first=store.configure(scope('coordinator'));await store.configure({...scope('member'),accountId:'b'})
 resolve({items:[{account_id:'old'}]});await first
 assert.deepEqual(store.getSnapshot().pages.members.items,[])
})
test('explicit pagination retains rows, rejects repeated cursor, and preserves Retry-After',async()=>{
 const store=new ManagementStore({page:async()=>({items:[{account_id:'x'}],next_cursor:'same'})})
 await store.configure(scope('coordinator'));await store.more('members')
 assert.equal(store.getSnapshot().pages.members.items.length,1);assert.equal(store.getSnapshot().pages.members.status,'error')
 const e=new ApiError('rate_limited','Wait',{retryAt:1234,status:429})
 const failed=new ManagementStore({page:async()=>{throw e}});await failed.configure(scope('coordinator'));assert.equal(failed.getSnapshot().pages.members.error,e)
})

test('confirmed expiry clears all scoped data and reports expiry once',async()=>{
 let expired=0
 const store=new ManagementStore({page:async()=>{throw new ApiError('unauthenticated','Expired',{status:401})}},()=>expired++)
 await store.configure(scope('owner'))
 assert.equal(expired,1);assert.equal(store.getSnapshot().scope,null)
 for(const page of Object.values(store.getSnapshot().pages))assert.deepEqual(page.items,[])
})
