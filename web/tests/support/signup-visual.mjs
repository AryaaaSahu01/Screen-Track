import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {origin,browserExecutable,evidenceURL,ownBrowser} from './browser-configuration.mjs'
import {setNativeWindowBounds} from './native-window.mjs'
import {atBrowserZoom} from './browser-zoom.mjs'

export async function signupVisual(){
 if(process.env.RECORDER_HEADLESS==='1')return {status:'NOT_RUN',reason:'Headless run has no genuine desktop window'}
 const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
 const context=await ownBrowser(chromium.launchPersistentContext(fileURLToPath(evidenceURL('profiles/signup-'+crypto.randomUUID())),{executablePath:browserExecutable,headless:false,viewport:null}))
 const result={status:'RUNNING',controlledAPI:true,viewport:null,windows:[],layouts:[],zoom:[],errors:[],unexpectedConsole:[],expectedHTTP:[]}
 await context.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname
  return route.fulfill(path==='/api/v1/me'?{status:401,json:{code:'unauthenticated',message:'Controlled signed out'}}:path==='/api/v1/auth/options'?{json:{email_signup_enabled:true,google_signup_enabled:false}}:{status:404,json:{code:'not_found',message:'Controlled unavailable'}})
 })
 const page=await context.newPage();page.setDefaultTimeout(6000)
 page.on('pageerror',e=>result.errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error')(/401|404/.test(m.text())?result.expectedHTTP:result.unexpectedConsole).push(m.text().replace(/https?:\/\/\S+/g,'[URL]'))})
 const cdp=await context.newCDPSession(page),{windowId,bounds}=await cdp.send('Browser.getWindowForTarget')
 const measure=()=>page.evaluate(()=>{
  const root=document.getElementById('root').getBoundingClientRect(),card=document.querySelector('.signup-card').getBoundingClientRect()
  const controls=[...document.querySelectorAll('.signup-card button,.signup-card a')].map(e=>{const r=e.getBoundingClientRect();return {label:e.textContent,left:r.left,right:r.right,width:r.width}})
  return {inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,root:root.width,card:{left:card.left,right:card.right,width:card.width},controls,cssZoom:getComputedStyle(document.documentElement).zoom,theme:document.documentElement.dataset.theme,font:getComputedStyle(document.body).fontFamily}
 })
 function validate(m){assert.equal(m.client,m.scroll);assert.ok(Math.abs(m.root-m.client)<=1);assert.ok(m.card.left>=0&&m.card.right<=m.client+1);assert.ok(m.controls.every(c=>c.left>=0&&c.right<=m.client+1));assert.match(m.font,/Segoe UI/)}
 async function shot(name){const s=await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});await writeFile(evidenceURL(name),Buffer.from(s.data,'base64'))}
 try{
  await page.goto(origin+'/signup');await page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Continue with email')?.disabled)
  for(const [name,next]of [['normal',{windowState:'normal',width:1366,height:900}],['maximized',{windowState:'maximized'}],['resized',{windowState:'normal',width:820,height:800}]]){
   await setNativeWindowBounds(cdp,windowId,next)
   await page.waitForFunction(()=>Math.abs(innerWidth-outerWidth)<80)
   const m=await measure();validate(m);result.windows.push({name,...m})
  }
  for(const theme of ['light','dark']){
   await page.emulateMedia({colorScheme:theme});await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);await page.waitForTimeout(200)
   const m=await measure();validate(m);result.layouts.push(m);await shot('signup-'+theme+'.png')
  }
  await page.getByRole('heading',{name:'Create your account',exact:true}).focus();await page.keyboard.press('Tab')
  result.keyboardFocus=await page.evaluate(()=>({text:document.activeElement.textContent,outline:getComputedStyle(document.activeElement).outlineStyle,outlineWidth:getComputedStyle(document.activeElement).outlineWidth}))
  assert.equal(result.keyboardFocus.text,'Continue with email');assert.notEqual(result.keyboardFocus.outline,'none')
  await page.keyboard.press('Tab');assert.equal(await page.getByRole('link',{name:'Sign in',exact:true}).evaluate(e=>e===document.activeElement),true)
  await setNativeWindowBounds(cdp,windowId,{windowState:'normal',width:1280,height:900})
  await page.waitForFunction(()=>Math.abs(innerWidth-outerWidth)<80)
  const before=await measure()
  await atBrowserZoom(context,page,200,async()=>{
   for(const theme of ['light','dark']){
    await page.emulateMedia({colorScheme:theme});await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);await page.waitForTimeout(200)
    const m=await measure();validate(m);assert.ok(Math.abs(m.dpr/before.dpr-2)<.01);assert.equal(m.outer[0],before.outer[0]);assert.equal(m.cssZoom,'1');result.zoom.push(m);await shot('signup-zoom200-'+theme+'.png')
   }
  },{edge:/msedge/i.test(browserExecutable)})
  result.restored=await measure();assert.equal(result.restored.dpr,before.dpr)
  assert.deepEqual(result.errors,[]);assert.deepEqual(result.unexpectedConsole,[]);result.status='PASS'
  return result
 }finally{
  await setNativeWindowBounds(cdp,windowId,bounds);await cdp.detach();await context.close();await writeFile(evidenceURL('signup-visual.json'),JSON.stringify(result,null,2))
 }
}
