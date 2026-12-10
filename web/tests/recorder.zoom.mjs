// Actual browser zoom in a fresh, task-owned persistent profile. Never opens a user's profile.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const edge=/msedge/i.test(browserExecutable),profile=fileURLToPath(evidenceURL('profiles/zoom-'+crypto.randomUUID()))
const context=await ownBrowser(chromium.launchPersistentContext(profile,{executablePath:browserExecutable,headless:false,viewport:null}))
const page=await context.newPage(),settings=await context.newPage(),result={controlledIdentity:true,actualBrowserZoom:true,measurements:[],errors:[],completed:false}
const user={id:'11111111-1111-4111-8111-111111111111',email:'zoom@example.test',display_name:'Zoom fixture',elevated:false}
const workspace={id:'22222222-2222-4222-8222-222222222222',name:'Personal workspace',kind:'personal',role:'owner',owner_id:user.id,time_zone:'UTC',created_at:new Date().toISOString()}
await context.route('**/api/**',r=>r.fulfill({json:new URL(r.request().url()).pathname==='/api/v1/recordings/summary'?{visible_business_sessions:0}:r.request().url().endsWith('/me')?user:r.request().url().includes('signing-keys')?{items:[]}:new URL(r.request().url()).pathname==='/api/v1/workspaces'?{items:[workspace]}:workspace}))
page.on('pageerror',e=>result.errors.push(e.message))
const cdp=await context.newCDPSession(settings),appCdp=await context.newCDPSession(page)
async function axClick(name){
 const deadline=Date.now()+10000;let node
 while(Date.now()<deadline){const tree=await cdp.send('Accessibility.getFullAXTree');node=tree.nodes.find(n=>n.backendDOMNodeId&&n.name?.value===name&&!n.ignored&&n.role?.value!=='InlineTextBox');if(node)break;await new Promise(r=>setTimeout(r,100))}
 if(!node)throw Error('Browser setting unavailable: '+name)
 await cdp.send('DOM.scrollIntoViewIfNeeded',{backendNodeId:node.backendDOMNodeId})
 const {model}=await cdp.send('DOM.getBoxModel',{backendNodeId:node.backendDOMNodeId}),q=model.content,x=(q[0]+q[2]+q[4]+q[6])/4,y=(q[1]+q[3]+q[5]+q[7])/4
 await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1})
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1})
}
async function setZoom(from,to){
 await settings.bringToFront()
 if(edge){await axClick('Page zoom '+from+'%');await axClick(to+'%')}
 else await settings.locator('#zoomLevel').selectOption(String(to/100))
 await page.bringToFront()
}
const measure=()=>page.evaluate(()=>({inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,root:document.getElementById('root').getBoundingClientRect().width,visualScale:visualViewport.scale,theme:document.documentElement.dataset.theme}))
let changed=false
try{
 await page.goto(origin);await page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
 await settings.goto((edge?'edge':'chrome')+'://settings/appearance')
 if(!edge)await settings.locator('#zoomLevel').waitFor()
 const before=await measure();result.before=before
 await setZoom(100,200);changed=true
 await page.waitForFunction(dpr=>devicePixelRatio>dpr,before.dpr)
 for(const theme of ['light','dark'])for(const view of ['Overview','People','Settings']){
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:view,exact:true}).click()
  await page.getByRole('heading',{name:view,exact:true}).waitFor()
  await page.locator('#theme-select').selectOption(theme)
  const value=await measure();assert.ok(Math.abs(value.dpr/before.dpr-2)<.01);assert.equal(value.outer[0],before.outer[0]);assert.ok(Math.abs(value.inner[0]*2-before.inner[0])<=2);assert.equal(value.client,value.scroll);assert.ok(Math.abs(value.root-value.client)<=1)
  if(view==='Overview'){await page.getByRole('button',{name:'Start recording',exact:true}).scrollIntoViewIfNeeded();assert.equal(await page.getByRole('button',{name:'Start recording',exact:true}).isEnabled(),true)}
  const controls=await page.locator('#workspace-select,#theme-select,button[type="submit"],.account-controls button').evaluateAll(elements=>elements.map(e=>{const r=e.getBoundingClientRect();return {label:e.getAttribute('id')??e.textContent,left:r.left,right:r.right,width:r.width}}))
  assert.ok(controls.every(r=>r.left>=-1&&r.right<=value.client+1),'Essential controls fit the actual zoomed CSS viewport')
  let totals
  if(view==='Overview'){const section=page.getByLabel('Recording totals',{exact:true});await section.locator('strong').last().filter({hasText:/^0$/}).waitFor();await section.scrollIntoViewIfNeeded();totals=await section.locator('strong').evaluateAll(elements=>elements.map(e=>{const r=e.getBoundingClientRect();return {value:e.textContent,left:r.left,right:r.right}}));assert.equal(totals.length,2);assert.ok(totals.every(r=>r.left>=-1&&r.right<=value.client+1))}
  result.measurements.push({view,...value,controls,totals})
  // CDP without a clip captures the actual visible surface; fullPage clipping can mis-scale at browser zoom.
  const shot=await appCdp.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false})
  await writeFile(evidenceURL('browser-zoom200-'+theme+'-'+view.toLowerCase()+'.png'),Buffer.from(shot.data,'base64'))
 }
 await setZoom(200,100);changed=false
 await page.waitForFunction(dpr=>devicePixelRatio===dpr,before.dpr);result.restored=await measure()
 assert.deepEqual(result.errors,[]);result.completed=true
}finally{
 if(changed){try{await setZoom(200,100);result.restored=await measure()}catch{result.restoreFailed=true}}
 await appCdp.detach();await cdp.detach();await context.close();await writeFile(evidenceURL('browser-zoom.json'),JSON.stringify(result,null,2))
}
console.log(JSON.stringify(result))
