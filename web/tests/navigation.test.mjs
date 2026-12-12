import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseRoute,routeURL,NavigationStore} from '../src/app/navigation.ts'
const id='22222222-2222-4222-8222-222222222222',record='33333333-3333-4333-8333-333333333333'
test('route serializes workspace/view/month/date/record/search and reloads without losing scope',()=>{
 const input={view:'recordings',workspace:id,month:'2024-02',date:'2024-02-29',recording:record,query:'Both notes'}
 const parsed=parseRoute(new URL(routeURL(input),'http://local.test'))
 for(const key of Object.keys(input))assert.equal(parsed[key],input[key])
 assert.equal(parseRoute(new URL('http://local.test/')).view,'overview')
})
test('invalid scope/date/path is explicit and never treated as another workspace',()=>{
 for(const url of ['/?workspace=bad','/recordings?month=2024-13','/recordings?date=2023-02-29','/other'])assert.ok(parseRoute(new URL(url,'http://local.test')).invalid)
 assert.equal(parseRoute(new URL('/recordings?date=2024-02-29','http://local.test')).month,'2024-02')
})
test('navigation observes Back/Forward, uses push versus replace, and tears down its listener',()=>{
 let url='http://local.test/',pop,removed=false;const writes=[]
 const store=new NavigationStore({href:()=>url,push:path=>{url=new URL(path,url).href;writes.push('push')},replace:path=>{url=new URL(path,url).href;writes.push('replace')},listen:callback=>{pop=callback;return()=>{removed=true}}})
 store.start()
 let changes=0;const stop=store.subscribe(()=>changes++)
 store.navigate({...store.getSnapshot(),view:'recordings',workspace:id,month:'2024-02'});assert.equal(store.getSnapshot().workspace,id)
 store.navigate({...store.getSnapshot(),query:'x'},true);assert.deepEqual(writes,['push','replace'])
 url='http://local.test/';pop();assert.equal(store.getSnapshot().view,'overview');assert.equal(store.getSnapshot().recording,null);assert.ok(changes>=3)
 stop();store.stop();assert.equal(removed,true)
})

test('signup is an explicit reloadable history route without weakening unknown-page validation',()=>{
 const parsed=parseRoute(new URL('http://local.test/signup'))
 assert.equal(parsed.view,'signup');assert.equal(parsed.invalid,null)
 assert.equal(routeURL(parsed),'/signup')
 assert.ok(parseRoute(new URL('http://local.test/signup/unknown')).invalid)
 let href='http://local.test/',pop;const history=[]
 const store=new NavigationStore({href:()=>href,push:p=>{history.push(p);href=new URL(p,href).href},replace:p=>{href=new URL(p,href).href},listen:fn=>{pop=fn;return()=>{}}})
 store.start();store.navigate({...store.getSnapshot(),view:'signup'});assert.deepEqual(history,['/signup'])
 href='http://local.test/';pop();assert.equal(store.getSnapshot().view,'overview')
 href='http://local.test/signup';pop();assert.equal(store.getSnapshot().view,'signup')
 store.stop()
})
