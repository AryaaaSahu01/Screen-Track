import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ThemeStore} from '../src/app/theme.ts'
test('light/dark/system selection respects live system changes and caches immutable snapshots',()=>{
 let listener;const media={matches:true,addEventListener:(name,fn)=>{listener=fn},removeEventListener:()=>{}}
 const values=new Map(),storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)}
 const theme=new ThemeStore(storage,media);theme.start();assert.equal(theme.getSnapshot().resolved,'dark');assert.equal(theme.getSnapshot(),theme.getSnapshot())
 theme.set('light');assert.equal(theme.getSnapshot().resolved,'light');media.matches=false;listener();assert.equal(theme.getSnapshot().resolved,'light')
 theme.set('system');assert.equal(theme.getSnapshot().resolved,'light');media.matches=true;listener();assert.equal(theme.getSnapshot().resolved,'dark')
 assert.equal(values.get('screen-track.theme'),'system');theme.stop()
})
test('invalid or throwing optional preference storage cannot prevent rendering',()=>{
 const theme=new ThemeStore({getItem(){throw Error()},setItem(){throw Error()}},{matches:false,addEventListener(){},removeEventListener(){}})
 assert.equal(theme.getSnapshot().preference,'system');assert.doesNotThrow(()=>theme.set('dark'));assert.equal(theme.getSnapshot().resolved,'dark');theme.stop()
})
