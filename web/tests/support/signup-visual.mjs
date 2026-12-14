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
 const result={status:'RUNNING',controlledAPI:true,staticRegistrationPreview:true,viewport:null,windows:[],layouts:[],zoom:[],errors:[],unexpectedConsole:[],expectedHTTP:[]}
 let mode='signed-out';const releases=[]
 await context.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname
  if(path==='/api/v1/me'&&mode==='checking')await new Promise(resolve=>releases.push(resolve))
  if(path==='/api/v1/me'&&mode==='error')return route.fulfill({status:503,json:{code:'unavailable',message:'The service could not be reached. Try again.'}})
  return route.fulfill({status:path==='/api/v1/me'?401:404,json:{code:'unavailable',message:'Controlled signed-out API'}})
 })
 const page=await context.newPage();page.setDefaultTimeout(6000)
 page.on('pageerror',e=>result.errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error')(/401|404|503/.test(m.text())?result.expectedHTTP:result.unexpectedConsole).push(m.text().replace(/https?:\/\/\S+/g,'[URL]'))})
 const cdp=await context.newCDPSession(page),{windowId,bounds}=await cdp.send('Browser.getWindowForTarget')
 const measure=()=>page.evaluate(()=>{
  const root=document.getElementById('root').getBoundingClientRect(),card=document.querySelector('.session-card').getBoundingClientRect(),frame=document.querySelector('.auth-layout'),brand=document.querySelector('.auth-brand .brand')
  const controls=[...document.querySelectorAll('.session-card input,.session-card button,.session-card a')].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}})
  return {inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,root:root.width,card:{left:card.left,right:card.right,width:card.width},controls,cssZoom:getComputedStyle(document.documentElement).zoom,documentScheme:getComputedStyle(document.documentElement).colorScheme,preference:document.documentElement.dataset.themePreference,font:getComputedStyle(frame).fontFamily,background:getComputedStyle(frame).backgroundImage,cardBackground:getComputedStyle(document.querySelector('.session-card')).backgroundColor,brandFont:getComputedStyle(brand).fontSize,brandSpacing:getComputedStyle(brand).letterSpacing,brandTransform:getComputedStyle(brand).textTransform}
 })
 function validate(m){assert.equal(m.documentScheme,'dark','Account scrollbars must stay dark without changing the dashboard preference');assert.equal(m.client,m.scroll);assert.ok(Math.abs(m.root-m.client)<=1);assert.ok(m.card.left>=0&&m.card.right<=m.client+1);assert.ok(m.controls.every(c=>c.left>=0&&c.right<=m.client+1));assert.match(m.font,/RedHatText/);assert.match(m.background,/keycloak-bg-darken/);assert.equal(m.cardBackground,'rgb(38, 41, 45)');assert.equal(m.brandTransform,'uppercase');if(m.client>=576)assert.equal(m.card.width,m.client>=1200?544:500)}
 async function shot(name){const m=await measure(),s=await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false}),buffer=Buffer.from(s.data,'base64');assert.ok(Math.abs(buffer.readUInt32BE(16)-m.inner[0]*m.dpr)<=3);await writeFile(evidenceURL(name),buffer)}
 try{
  await page.goto(origin+'/signup');await page.getByRole('heading',{name:'Create your account',exact:true}).waitFor();await page.evaluate(()=>{document.activeElement?.blur();return document.fonts.ready})
  for(const [name,next]of [['normal',{windowState:'normal',width:1366,height:1000}],['maximized',{windowState:'maximized'}],['resized',{windowState:'normal',width:820,height:800}]]){
   await setNativeWindowBounds(cdp,windowId,next);await page.waitForFunction(()=>Math.abs(innerWidth-outerWidth)<80)
   const m=await measure();validate(m);result.windows.push({name,...m});await shot('signup-'+name+'.png');if(name==='maximized')await page.screenshot({path:fileURLToPath(evidenceURL('signup-full-page.png')),fullPage:true})
  }
  await setNativeWindowBounds(cdp,windowId,{windowState:'normal',width:1366,height:1000})
  for(const theme of ['light','dark']){
   await page.emulateMedia({colorScheme:theme});await page.waitForTimeout(100)
   const m=await measure();validate(m);result.layouts.push({system:theme,...m});await shot('signup-system-'+theme+'.png')
  }
  await page.getByRole('heading',{name:'Create your account',exact:true}).focus();await page.keyboard.press('Tab')
  assert.equal(await page.getByRole('button',{name:'Check availability again',exact:true}).evaluate(e=>e===document.activeElement),true)
  await page.keyboard.press('Tab')
  assert.equal(await page.getByRole('link',{name:'Sign in',exact:true}).evaluate(e=>e===document.activeElement),true)
  result.keyboardFocus=await page.evaluate(()=>({text:document.activeElement.textContent,outline:getComputedStyle(document.activeElement).outlineStyle,outlineWidth:getComputedStyle(document.activeElement).outlineWidth}))
  assert.notEqual(result.keyboardFocus.outline,'none')
  await page.keyboard.press('Tab');assert.equal(await page.getByRole('link',{name:'Back to sign in',exact:true}).evaluate(e=>e===document.activeElement),true)
  await setNativeWindowBounds(cdp,windowId,{windowState:'normal',width:1280,height:900});await page.waitForFunction(()=>Math.abs(innerWidth-outerWidth)<80)
  const before=await measure()
  await atBrowserZoom(context,page,200,async()=>{
   const m=await measure();validate(m);assert.ok(Math.abs(m.dpr/before.dpr-2)<.01);assert.equal(m.outer[0],before.outer[0]);assert.equal(m.cssZoom,'1');result.zoom.push(m);await shot('signup-zoom200.png')
   await page.getByRole('link',{name:'Back to sign in',exact:true}).scrollIntoViewIfNeeded();await shot('signup-zoom200-footer.png')
  },{edge:/msedge/i.test(browserExecutable)})
  result.restored=await measure();assert.equal(result.restored.dpr,before.dpr)
  result.states=[]
  for(const next of ['entry','checking','error']){
   mode=next;await page.goto(origin)
   if(next==='checking')await page.getByText('Checking your session…',{exact:true}).waitFor()
   else if(next==='error')await page.getByRole('heading',{name:'We couldn’t check your session',exact:true}).waitFor()
   else await page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
   const m=await measure();validate(m);await shot('account-'+next+'.png');result.states.push({state:next,...m})
   for(const release of releases.splice(0))release()
  }
  assert.deepEqual(result.errors,[]);assert.deepEqual(result.unexpectedConsole,[]);result.status='PASS'
  return result
 }finally{
  for(const release of releases.splice(0))release();await setNativeWindowBounds(cdp,windowId,bounds);await cdp.detach();await context.close();await writeFile(evidenceURL('signup-visual.json'),JSON.stringify(result,null,2))
 }
}
