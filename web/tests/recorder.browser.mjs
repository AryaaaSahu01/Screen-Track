import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import {openLatest,chooseWorkspace} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {writeFile,mkdir} from 'node:fs/promises'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const out=evidenceURL()
await mkdir(out,{recursive:true})
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'}))
const context=await browser.newContext({viewport:null})
const result={fixture:true,groups:[],errors:[],network:[],blockedExternal:[],metrics:{},measurements:{}}
const user={id:'11111111-1111-4111-8111-111111111111',email:'recorder@example.test',display_name:'Recorder runtime fixture',elevated:true}
const personal={id:'22222222-2222-4222-8222-222222222222',name:'Personal recording fixture',kind:'personal',owner_id:user.id,role:'owner',time_zone:'UTC',created_at:new Date().toISOString()}
const other={...personal,id:'33333333-3333-4333-8333-333333333333',name:'Another workspace fixture'}
await context.route('**/*',route=>{
 const url=new URL(route.request().url())
 if(url.origin!==origin){result.blockedExternal.push(url.origin);return route.abort()}
 if(!url.pathname.startsWith('/api/'))return route.continue()
 if(url.pathname==='/api/v1/recordings/summary')return route.fulfill({json:{visible_business_sessions:0}})
 if(url.pathname==='/api/v1/me/signing-keys')return route.fulfill({json:{items:[]}})
 if(url.pathname==='/api/v1/me')return route.fulfill({json:user})
 if(url.pathname==='/api/v1/workspaces')return route.fulfill({json:{items:[personal,other]}})
 const workspace=[personal,other].find(w=>url.pathname==='/api/v1/workspaces/'+w.id)
 return route.fulfill({status:workspace?200:404,json:workspace||{code:'not_found',message:'Controlled API fixture'}})
})
await installControlledFolder(context);await context.addInitScript(()=>{
 Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360
  const ctx=canvas.getContext('2d');let frame=0
  const draw=()=>{ctx.fillStyle=frame++%2?'#3155a6':'#17212f';ctx.fillRect(0,0,640,360);ctx.fillStyle='white';ctx.font='24px sans-serif';ctx.fillText('Controlled source '+frame,40,100)}
  draw();const interval=setInterval(draw,200),stream=canvas.captureStream(5)
  stream.getTracks()[0].addEventListener('ended',()=>clearInterval(interval));return stream
 }})
})
const page=await context.newPage();page.setDefaultTimeout(15000)
page.on('pageerror',e=>result.errors.push(e.message))
page.on('console',m=>{if(m.type()==='error')result.errors.push(m.text())})
page.on('response',r=>{const u=new URL(r.url());result.network.push({method:r.request().method(),path:u.pathname,status:r.status()})})
try{
 await page.goto(origin)
 await page.getByRole('heading',{name:'Start a session'}).waitFor()
 await page.getByLabel('Mode',{exact:true}).selectOption('both')
 await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click()
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 result.groups.push('gesture controlled stream, one engine started')
 await page.waitForTimeout(2200)
 await page.getByRole('button',{name:'Pause',exact:true}).click()
 await page.waitForTimeout(500)
 await page.getByRole('button',{name:'Resume',exact:true}).click()
 await chooseWorkspace(page,other.name)
 await page.getByRole('heading',{level:1,name:'Overview',exact:true}).waitFor()
 assert.match(await page.getByLabel('Current recording').innerText(),/Personal recording fixture/)
 for(const view of ['People','Settings','Overview']){
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:view,exact:true}).click()
  await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Stop',exact:true}).isEnabled(),true)
 }
 result.groups.push('pause/resume and workspace, People and Settings navigation preserve pinned capture')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 result.groups.push('focus session revalidation preserves capture')
 await page.waitForTimeout(Number(process.env.RECORDER_MS||60000))
 const status=await page.getByLabel('Current recording').innerText();result.metrics.captureStatus=status
 const stopped=Date.now()
 await page.getByRole('button',{name:'Stop',exact:true}).click()
 await openLatest(page,{workspace:personal.name})
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:150000})
 result.metrics.stopAndEncodeMs=Date.now()-stopped
 result.metrics.outputs=await page.locator('.recording-output > p').allTextContents()
 await page.getByRole('button',{name:'Play local Fast',exact:true}).click()
 const video=page.getByLabel('Locally decrypted timelapse')
 await video.waitFor()
 await video.evaluate(v=>new Promise((resolve,reject)=>{if(v.readyState>=1)return resolve();v.onloadedmetadata=()=>resolve();v.onerror=()=>reject(Error('Playback failed'))}))
 result.metrics.fastPlayback=await verifyPlayback(video)
 result.metrics.fast=await video.evaluate(v=>({duration:v.duration,width:v.videoWidth,height:v.videoHeight}))
 await page.getByRole('button',{name:'Close playback',exact:true}).click()
 await page.getByRole('button',{name:'Play local Screenshots',exact:true}).click()
 await video.evaluate(v=>new Promise((resolve,reject)=>{if(v.readyState>=1)return resolve();v.onloadedmetadata=()=>resolve();v.onerror=()=>reject(Error('Playback failed'))}))
 result.metrics.screenshotsPlayback=await verifyPlayback(video)
 result.metrics.screenshots=await video.evaluate(v=>({duration:v.duration,width:v.videoWidth,height:v.videoHeight}))
 assert.equal(result.metrics.fast.width,640);assert.equal(result.metrics.fast.height,360)
 const fastCount=Number(result.metrics.outputs[0].match(/(\d+) samples/)[1]), screenshotCount=Number(result.metrics.outputs[1].match(/(\d+) samples/)[1])
 assert.ok(Math.abs(result.metrics.fast.duration-fastCount/30)<0.001,'Fast frame timing drift')
 assert.ok(Math.abs(result.metrics.screenshots.duration-screenshotCount*0.5)<0.001,'Screenshot hold timing drift')
 await page.getByRole('button',{name:'Close playback',exact:true}).click()
 result.groups.push('actual self-hosted FFmpeg worker, encrypted final storage and client playback Both')
 await page.reload();await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
 result.groups.push('durable reopen after reload')
 result.measurements=await page.evaluate(()=>({inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,root:document.documentElement.getBoundingClientRect().toJSON(),client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}))
 assert.equal(result.measurements.scroll,result.measurements.client)
 await page.screenshot({path:fileURLToPath(new URL('production-controlled.png',out)),fullPage:true})
 assert.equal(result.blockedExternal.length,0)
 assert.ok(result.network.some(r=>r.path.endsWith('.wasm')&&r.status===200))
 assert.ok(result.network.some(r=>r.path.endsWith('/worker.js')&&r.status===200))
 assert.deepEqual(result.errors,[])
}finally{await writeFile(new URL('production-controlled.json',out),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify({groups:result.groups,metrics:result.metrics,errors:result.errors}))
