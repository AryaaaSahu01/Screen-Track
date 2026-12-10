import assert from 'node:assert/strict'
import {test} from 'node:test'
import {NavigationStore} from '../src/app/navigation.ts'
import {ThemeStore} from '../src/app/theme.ts'
import {ManagementStore} from '../src/features/management/store.ts'
import {HistoryStore} from '../src/features/history/history.ts'
import {ApiError} from '../src/lib/api.ts'
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const w={id:'22222222-2222-4222-8222-222222222222',kind:'business',role:'owner',time_zone:'UTC'},account='11111111-1111-4111-8111-111111111111'
const scope={accountId:account,workspace:w,view:'people'},hs={accountId:account,workspace:w,month:'2026-12',date:null,recent:false},calendar={month:'2026-12',time_zone:'UTC',days:[]}
const row={id:'33333333-3333-4333-8333-333333333333',account_id:account,workspace_id:w.id,mode:'both',status:'local_finalized',active_ms:1000,started_at:'2026-12-01T00:00:00Z'}

test('navigation construction is inert and setup-cleanup-setup restores one popstate listener',()=>{
 let url='http://local.test/',notifications=0;const listeners=new Set()
 const store=new NavigationStore({href:()=>url,push:p=>url=new URL(p,url).href,replace:p=>url=new URL(p,url).href,listen:fn=>{listeners.add(fn);return()=>listeners.delete(fn)}})
 assert.equal(listeners.size,0,'render-time construction must not attach a global listener')
 const unsubscribe=store.subscribe(()=>notifications++);store.start();store.start();assert.equal(listeners.size,1)
 store.stop();store.stop();assert.equal(listeners.size,0)
 url='http://local.test/people';store.start();assert.equal(store.getSnapshot().view,'people')
 url='http://local.test/settings';for(const fn of listeners)fn();assert.equal(store.getSnapshot().view,'settings');assert.ok(notifications>=2)
 unsubscribe();store.stop();assert.equal(listeners.size,0)
})
test('theme construction is inert and replay restores live system changes without losing subscribers',()=>{
 const listeners=new Set(),media={matches:false,addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn)}
 const store=new ThemeStore(undefined,media);assert.equal(listeners.size,0)
 let changes=0;const unsubscribe=store.subscribe(()=>changes++);store.start();store.start();assert.equal(listeners.size,1)
 store.stop();assert.equal(listeners.size,0);media.matches=true;store.start();assert.equal(store.getSnapshot().resolved,'dark')
 media.matches=false;for(const fn of listeners)fn();assert.equal(store.getSnapshot().resolved,'light');assert.equal(changes,2)
 unsubscribe();store.stop();assert.equal(listeners.size,0)
})
test('effect replay does not erase independently owned history/management subscriptions',async()=>{
 const management=new ManagementStore({page:async()=>({items:[]})}),history=new HistoryStore({recordings:async()=>({items:[]}),calendar:async()=>calendar})
 for(const [store,s] of [[management,{...scope,workspace:{...w,role:'coordinator'}}],[history,hs]]){
  let updates=0;const unsubscribe=store.subscribe(()=>updates++);await store.configure(s);store.stop();const before=updates;await store.configure(s);assert.ok(updates>before)
  unsubscribe();store.stop()
 }
})
test('mutation refresh owns its collection; an old load-more cannot resurrect removed members',async()=>{
 const old=deferred();let calls=0,oldSignal;const otherSignals=[]
 const store=new ManagementStore({page:async(_,kind,cursor,signal)=>{if(kind!=='members'){otherSignals.push(signal);return {items:[]}}if(++calls===1)return {items:[{account_id:'removed'}],next_cursor:'next'};if(cursor){oldSignal=signal;return old.promise}return {items:[{account_id:'kept'}]}}})
 await store.configure(scope);const more=store.more('members');await store.refresh('members')
 assert.equal(oldSignal.aborted,true);assert.ok(otherSignals.every(s=>!s.aborted),'members refresh must not cancel other collections')
 old.resolve({items:[{account_id:'removed'}],next_cursor:'obsolete'});await more
 assert.deepEqual(store.getSnapshot().pages.members.items,[{account_id:'kept'}]);assert.equal(store.getSnapshot().pages.members.next,undefined);assert.equal(store.getSnapshot().pages.members.status,'ready')
})
for(const late of ['success','failure','401'])test('newest overlapping refresh alone owns rows/error/loading: '+late,async()=>{
 const a=deferred(),b=deferred();let calls=0,expired=0
 const store=new ManagementStore({page:async()=>++calls===1?{items:[]}:calls===2?a.promise:b.promise},()=>expired++)
 await store.configure({...scope,workspace:{...w,role:'coordinator'}});const first=store.refresh('members'),second=store.refresh('members')
 if(late==='success')a.resolve({items:[{account_id:'old'}],next_cursor:'old'});else a.reject(new ApiError(late==='401'?'unauthenticated':'network','Old error',{status:late==='401'?401:503}))
 await first;assert.equal(store.getSnapshot().pages.members.status,'loading');assert.equal(store.getSnapshot().pages.members.error,null);assert.equal(expired,0)
 b.resolve({items:[{account_id:'new'}]});await second;assert.deepEqual(store.getSnapshot().pages.members.items,[{account_id:'new'}]);assert.equal(store.getSnapshot().pages.members.status,'ready')
})
test('role change invalidates history scope/detail before new server authority resolves',async()=>{
 const next=deferred();let calls=0
 const store=new HistoryStore({recordings:async()=>++calls===1?{items:[row]}:next.promise,calendar:async()=>calendar,recording:async()=>row})
 await store.configure(hs);await store.open(row.id)
 const changed=store.configure({...hs,workspace:{...w,role:'member'}})
 assert.equal(store.getSnapshot().scope.workspace.role,'member');assert.deepEqual(store.getSnapshot().page.items,[]);assert.equal(store.getSnapshot().detail.item,null)
 next.resolve({items:[]});await changed;assert.equal(calls,2)
})
test('fresh denied detail invalidates cached server row while recording-specific404 leaves unrelated rows',async()=>{
 const other={...row,id:'44444444-4444-4444-8444-444444444444'}
 const store=new HistoryStore({recordings:async()=>({items:[row,other]}),calendar:async()=>calendar,recording:async()=>{throw new ApiError('not_found','Gone',{status:404})}})
 await store.configure(hs);await store.open(row.id)
 assert.equal(store.getSnapshot().detail.item,null);assert.deepEqual(store.getSnapshot().page.items,[other]);assert.equal(store.getSnapshot().scope.workspace.id,w.id)
})
