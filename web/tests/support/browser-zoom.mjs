// Actual browser zoom in a task-owned profile; always restore its previous setting.
export async function atBrowserZoom(context,page,percent,run,{edge=false}={}){
 const settings=await context.newPage()
 const cdp=await context.newCDPSession(settings)
 let original
 async function zoomNode(){
  const deadline=Date.now()+5000
  while(Date.now()<deadline){
   const tree=await cdp.send('Accessibility.getFullAXTree')
   const node=tree.nodes.find(n=>n.backendDOMNodeId&&/^Page zoom \d+%$/.test(n.name?.value??'')&&!n.ignored&&n.role?.value!=='InlineTextBox')
   if(node)return node
   await new Promise(r=>setTimeout(r,80))
  }
  throw Error('Browser zoom setting did not load')
 }
 async function click(name){
  const deadline=Date.now()+5000;let node
  while(Date.now()<deadline){
   const tree=await cdp.send('Accessibility.getFullAXTree')
   node=tree.nodes.find(n=>n.backendDOMNodeId&&n.name?.value===name&&!n.ignored&&n.role?.value!=='InlineTextBox')
   if(node)break
   await new Promise(r=>setTimeout(r,80))
  }
  if(!node)throw Error('Browser setting unavailable: '+name)
  await cdp.send('DOM.scrollIntoViewIfNeeded',{backendNodeId:node.backendDOMNodeId})
  const {model}=await cdp.send('DOM.getBoxModel',{backendNodeId:node.backendDOMNodeId}),q=model.content
  const x=(q[0]+q[2]+q[4]+q[6])/4,y=(q[1]+q[3]+q[5]+q[7])/4
  await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1})
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1})
 }
 async function set(value){
  await settings.bringToFront()
  if(edge){const node=await zoomNode();await click(node.name.value);await click(value+'%')}
  else await settings.locator('#zoomLevel').selectOption(String(value/100))
  await page.bringToFront()
 }
 const dpr=await page.evaluate(()=>devicePixelRatio)
 try{
  await settings.goto((edge?'edge':'chrome')+'://settings/appearance')
  original=edge?Number((await zoomNode()).name.value.match(/\d+/)[0]):Number(await settings.locator('#zoomLevel').inputValue())*100
  await set(percent)
  await page.waitForFunction(({dpr,ratio})=>Math.abs(devicePixelRatio/dpr-ratio)<.01,{dpr,ratio:percent/original})
  return await run({original,dpr})
 }finally{
  try{if(original!==undefined){await set(original);await page.waitForFunction(d=>devicePixelRatio===d,dpr)}}finally{await cdp.detach();await settings.close()}
 }
}
