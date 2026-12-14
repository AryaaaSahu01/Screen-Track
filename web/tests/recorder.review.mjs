import {prepareRecordingFolder} from './support/controlled-folder.mjs'
import {openLatest,deviceOptions} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'}))
const result={controlledSource:true,controlledFolder:true,realFFmpeg:true,externalBlocked:true,groups:[],errors:[],expectedHTTP:[],network:[],metrics:{},layout:[]}
async function fixture({slow=false,folder=false}={}){
 const context=await browser.newContext({viewport:null}),page=await context.newPage()
 const user={id:'11111111-1111-4111-8111-111111111111',email:'review@example.test',display_name:'Recorder review fixture',elevated:false}
 const workspace={id:'22222222-2222-4222-8222-222222222222',name:'Personal review workspace',kind:'personal',owner_id:user.id,role:'owner',time_zone:'UTC',created_at:new Date().toISOString()}
 await context.route('**/*',route=>{
  const u=new URL(route.request().url())
  if(u.origin!==origin){result.errors.push('External asset request');return route.abort()}
  if(!u.pathname.startsWith('/api/'))return route.continue()
  return route.fulfill({json:u.pathname==='/api/v1/recordings/summary'?{visible_business_sessions:0}:u.pathname==='/api/v1/me'?user:u.pathname==='/api/v1/me/signing-keys'?{items:[]}:u.pathname==='/api/v1/workspaces'?{items:[workspace]}:workspace})
 })
 await context.addInitScript(({slow})=>{
  window.__permission='granted';window.__permissionWaiters=[];window.__journalFail=false;window.__permissionRequests=0
  const query=FileSystemHandle.prototype.queryPermission,request=FileSystemHandle.prototype.requestPermission
  const permission=(handle,original,options)=>window.__permission==='delay'?new Promise(resolve=>window.__permissionWaiters.push(resolve)):window.__permission==='denied'?Promise.resolve('denied'):original.call(handle,options)
  FileSystemHandle.prototype.queryPermission=function(options){return permission(this,query,options)}
  FileSystemHandle.prototype.requestPermission=function(options){window.__permissionRequests++;return permission(this,request,options)}
  window.showDirectoryPicker=async()=>(await navigator.storage.getDirectory()).getDirectoryHandle('controlled-review-folder',{create:true})
  const writable=FileSystemFileHandle.prototype.createWritable
  FileSystemFileHandle.prototype.createWritable=function(options){if(window.__journalFail&&this.name.endsWith('.strecord'))return Promise.reject(new DOMException('Controlled journal write failure','NotAllowedError'));return writable.call(this,options)}
  const Worker=window.Worker
  window.Worker=class extends Worker{
   delayed=false
   postMessage(message,transfer){
    if(slow&&!this.delayed&&message.type==='EXEC'&&message.data.args.includes('frame%03d.jpg')){
     this.delayed=true;window.__workerStarted=performance.now()
     this.addEventListener('message',event=>{if(event.data?.id===message.id&&event.data?.type!=='LOG'){window.__workerEnded=performance.now()} })
     setTimeout(()=>super.postMessage(message,transfer),6000);return
    }
    super.postMessage(message,transfer)
   }
  }
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{
   const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360
   const g=canvas.getContext('2d');g.fillStyle='#3155a6';g.fillRect(0,0,640,360)
   window.__source=canvas.captureStream(5);return window.__source
  }})
 },{slow})
 page.setDefaultTimeout(20000)
 page.on('pageerror',e=>result.errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error')result.errors.push(m.text())})
 page.on('response',r=>{const u=new URL(r.url());if(u.origin===origin)result.network.push({method:r.request().method(),path:u.pathname,status:r.status()})})
 try{
  await page.goto(origin);await page.getByRole('heading',{name:'Start a session'}).waitFor()
  if(folder){await deviceOptions(page);await page.getByRole('button',{name:'Choose folder',exact:true}).click()}
  await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click()
  await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
  return {context,page}
 }catch(error){await context.close();throw error}
}
async function stopped(page){
 await page.getByRole('button',{name:'Stop',exact:true}).click()
 assert.ok(await page.evaluate(()=>window.__source.getTracks().every(t=>t.readyState==='ended')))
 await openLatest(page)
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:120000})
}
try{
 let f=await fixture({folder:true})
 try{
  await f.page.waitForTimeout(1200)
  await f.page.evaluate(()=>{window.__permission='delay';window.__requestsAtPause=window.__permissionRequests})
  await f.page.getByRole('button',{name:'Pause',exact:true}).click()
  await f.page.getByRole('button',{name:'Resume',exact:true}).waitFor({timeout:1000})
  assert.equal(await f.page.evaluate(()=>window.__permissionRequests-window.__requestsAtPause),0)
  assert.equal(await f.page.getByRole('button',{name:'Stop',exact:true}).isEnabled(),true)
  result.groups.push('rendered Pause changes immediately while selected-folder checkpoint permission is stalled')
  await f.page.evaluate(()=>{window.__permission='denied';window.__permissionWaiters.splice(0).forEach(resolve=>resolve('denied'))})
  await f.page.getByRole('alert').filter({hasText:/permission/}).waitFor()
  await f.page.getByRole('button',{name:'Resume',exact:true}).click()
  assert.match(await f.page.getByLabel('Current recording').innerText(),/Paused/)
  result.groups.push('denied folder permission retains paused capture and visible recoverable error')
  await f.page.evaluate(()=>{window.__permission='granted'})
  await f.page.getByRole('button',{name:'Resume',exact:true}).click()
  await f.page.getByRole('button',{name:'Pause',exact:true}).waitFor()
  await f.page.evaluate(()=>{window.__journalFail=true})
  await f.page.getByRole('button',{name:'Pause',exact:true}).click()
  await f.page.getByRole('alert').filter({hasText:/journal write/}).waitFor()
  assert.match(await f.page.getByLabel('Current recording').innerText(),/checkpoint was not saved/)
  await f.page.getByRole('button',{name:'Resume',exact:true}).click()
  assert.match(await f.page.getByLabel('Current recording').innerText(),/Paused/)
  await f.page.evaluate(()=>{window.__journalFail=false})
  await stopped(f.page)
  result.groups.push('failed folder journal cannot resume capture; restored storage finishes retained encrypted samples')
 }finally{await f.context.close()}
 f=await fixture({slow:true})
 try{
  const began=await f.page.evaluate(()=>performance.now())
  await f.page.waitForFunction(()=>Number.isFinite(window.__workerStarted),null,{timeout:20000})
  await f.page.waitForFunction(()=>Number.isFinite(window.__workerEnded),null,{timeout:15000})
  await f.page.waitForTimeout(350)
  const banner=await f.page.getByLabel('Current recording').innerText()
  const clock=await f.page.evaluate(()=>({raw:performance.now(),workerWait:window.__workerEnded-window.__workerStarted}))
  const active=Number(banner.match(/([\d.]+) active seconds/)[1]),accepted=Number(banner.match(/(\d+) fast \/ /)[1]),missed=Number(banner.match(/(\d+) missed/)[1])
  assert.ok(active>13,'Live worker time must be charged');assert.ok(clock.workerWait>=6000)
  assert.ok(Math.abs(active-(clock.raw-began)/1000)<1.5,'Capture time follows continuing heartbeats')
  assert.ok(missed>=5,'Busy encoder slots are missed, never fabricated')
  await stopped(f.page)
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).click()
  const video=f.page.getByLabel('Locally decrypted timelapse');await video.waitFor()
  await video.evaluate(v=>new Promise((resolve,reject)=>{if(v.readyState>=1)return resolve();v.onloadedmetadata=()=>resolve();v.onerror=()=>reject(Error('Client playback failed'))}))
  const playback=await verifyPlayback(video)
  const output=await video.evaluate(async v=>({duration:v.duration,width:v.videoWidth,height:v.videoHeight,bytes:Number((await fetch(v.currentSrc)).headers.get('content-length'))}))
  assert.ok(Math.abs(output.duration-accepted/30)<.04)
  result.metrics={captureSeconds:active,rawSeconds:(clock.raw-began)/1000,accepted,missed,workerWaitMS:clock.workerWait,output,playback}
  result.groups.push('six-second real FFmpeg worker delay with live heartbeats preserves active time, honest missed slots and client-decrypted playback')
  const measured=await f.page.evaluate(()=>({inner:[innerWidth,innerHeight],root:[document.documentElement.clientWidth,document.documentElement.scrollWidth],viewportScale:visualViewport?.scale,focusVisible:!!document.querySelector('video')}))
  assert.equal(measured.root[0],measured.root[1]);result.layout.push(measured)
  await f.page.screenshot({path:fileURLToPath(evidenceURL('review-headed.png')),fullPage:true})
 }finally{await f.context.close()}
 assert.deepEqual(result.errors,[]);result.completed=true
}finally{await writeFile(evidenceURL('review.json'),JSON.stringify(result,null,2));await browser.close()}
console.log(JSON.stringify(result))
