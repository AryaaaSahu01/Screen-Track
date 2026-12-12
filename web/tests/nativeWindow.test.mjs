
import test from 'node:test'
import assert from 'node:assert/strict'
import {setNativeWindowBounds} from './support/native-window.mjs'

test('native resize waits for observed normal state and never combines state with geometry',async()=>{
 let state='maximized',restoring=false,reads=0,sized=false
 const cdp={async send(method,value){
  if(method==='Browser.getWindowBounds'){
   if(restoring&&++reads===2){state='normal';restoring=false}
   return {bounds:{windowState:state}}
  }
  assert.equal(method,'Browser.setWindowBounds')
  const b=value.bounds
  if(b.windowState){
   assert.deepEqual(Object.keys(b),['windowState'])
   if(b.windowState==='normal'){restoring=true;reads=0}else state=b.windowState
  }else{
   assert.equal(state,'normal','resize must follow an observed completed restore')
   assert.equal(restoring,false)
   assert.deepEqual(b,{width:1100,height:800})
   sized=true
  }
 }}
 await setNativeWindowBounds(cdp,7,{windowState:'normal',width:1100,height:800})
 assert.equal(sized,true);assert.equal(state,'normal')
 await setNativeWindowBounds(cdp,7,{windowState:'maximized'})
 assert.equal(state,'maximized')
})
