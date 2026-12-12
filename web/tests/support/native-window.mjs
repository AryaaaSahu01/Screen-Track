// CDP may acknowledge restore before the desktop window has left maximized state.
// Observe normal before issuing geometry, and never combine geometry/state.
export async function setNativeWindowBounds(cdp,windowId,bounds){
 const {windowState,...geometry}=bounds
 async function state(value){
  await cdp.send('Browser.setWindowBounds',{windowId,bounds:{windowState:value}})
  const deadline=Date.now()+5000
  while(Date.now()<deadline){
   if((await cdp.send('Browser.getWindowBounds',{windowId})).bounds.windowState===value)return
   await new Promise(resolve=>setTimeout(resolve,25))
  }
  throw Error('Native browser window did not reach '+value+' state')
 }
 if(Object.keys(geometry).length){
  await state('normal')
  await cdp.send('Browser.setWindowBounds',{windowId,bounds:geometry})
 }
 if(windowState&&!(windowState==='normal'&&Object.keys(geometry).length))await state(windowState)
}
