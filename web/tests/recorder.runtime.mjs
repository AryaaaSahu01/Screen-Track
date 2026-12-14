import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import {openLatest} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:true}))
const result={controlledStream:true,controlledActiveClock:true,realFFmpeg:true,externalBlocked:true,cases:[],errors:[],external:[]}
async function runCase({mode,width,height,quality='standard',count,portrait=false,noise=false}){
 const context=await browser.newContext({viewport:{width:1366,height:768}}),page=await context.newPage();page.setDefaultTimeout(30000)
 const user={id:'11111111-1111-4111-8111-111111111111',email:'runtime@example.test',display_name:'Runtime fixture',elevated:false}
 const workspace={id:'22222222-2222-4222-8222-222222222222',owner_id:user.id,kind:'personal',name:'Local runtime fixture',role:'owner',time_zone:'UTC',created_at:new Date().toISOString()}
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());if(u.origin!==origin){result.external.push(u.origin);return r.abort()}
  if(!u.pathname.startsWith('/api/'))return r.continue()
  if(u.pathname==='/api/v1/recordings/summary')return r.fulfill({json:{visible_business_sessions:0}})
  if(u.pathname==='/api/v1/me')return r.fulfill({json:user})
  if(u.pathname==='/api/v1/me/signing-keys')return r.fulfill({json:{items:[]}})
  return r.fulfill({json:u.pathname==='/api/v1/workspaces'?{items:[workspace]}:workspace})
 })
 await installControlledFolder(context);await context.addInitScript(({width,height,noise})=>{
  const realNow=performance.now.bind(performance);window.__time=0;window.__streams=0;window.__ops=[];window.__maxFrameBatch=0;window.__maxWrite=0
  Object.defineProperty(performance,'now',{value:()=>window.__time})
  const NativeWorker=window.Worker
  window.Worker=class extends NativeWorker{
   jobs=new Map();frameBytes=0
   constructor(...args){super(...args);this.addEventListener('message',e=>{const pending=this.jobs.get(e.data?.id);if(pending){this.jobs.delete(e.data.id);window.__ops.push({type:pending.type,ms:realNow()-pending.start})}})}
   postMessage(message,transfer){
    if(['EXEC','LOAD'].includes(message.type)){
     this.jobs.set(message.id,{type:message.type,start:realNow()})
     if(message.type==='EXEC'){window.__maxFrameBatch=Math.max(window.__maxFrameBatch,this.frameBytes);this.frameBytes=0}
    }
    if(message.type==='WRITE_FILE'){
     const size=message.data.data?.byteLength||0;window.__maxWrite=Math.max(window.__maxWrite,size)
     if(message.data.path.endsWith('.jpg'))this.frameBytes+=size
    }
    super.postMessage(message,transfer)
   }
  }
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{
   window.__streams++
   const c=document.createElement('canvas');c.width=width;c.height=height
   const g=c.getContext('2d')
   if(noise){
    const image=g.createImageData(width,height);let seed=42
    for(let i=0;i<image.data.length;i+=4){seed=(1664525*seed+1013904223)>>>0;image.data[i]=seed&255;image.data[i+1]=(seed>>>8)&255;image.data[i+2]=(seed>>>16)&255;image.data[i+3]=255}
    g.putImageData(image,0,0)
   }else{g.fillStyle='#3155a6';g.fillRect(0,0,width,height);g.fillStyle='white';g.fillRect(0,0,width/5,height/5)}
   return c.captureStream(5)
  }})
 },{width,height,noise})
 page.on('pageerror',e=>result.errors.push(e.message));page.on('console',m=>{if(m.type()==='error')result.errors.push(m.text())})
 try{
  await page.goto(origin);await page.getByRole('heading',{name:'Start a session'}).waitFor()
  await page.getByLabel('Mode',{exact:true}).selectOption(mode);await page.getByLabel('Quality',{exact:true}).selectOption(quality)
  const began=Date.now()
  await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click()
  await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
  await page.waitForFunction(mode=>document.querySelector('.recording-banner')?.innerText.includes(mode==='screenshots'?'/ 1 screenshot':'1 fast /'),mode)
  if(mode==='screenshots'){
   for(let i=1;i<=60;i++){await page.evaluate(n=>{window.__time=n*1000+1},i);await page.waitForTimeout(110)}
   await page.waitForFunction(()=>document.querySelector('.recording-banner')?.innerText.includes('/ 3 screenshot'))
  }else{
   for(let i=1;i<count;i++){
    await page.evaluate(n=>{window.__time=n*1000+1},i)
    await page.waitForFunction(n=>document.querySelector('.recording-banner')?.innerText.includes(n+' fast /'),i+1)
   }
  }
  const captureText=await page.getByLabel('Current recording').innerText()
  await page.evaluate(n=>{window.__time=n},mode==='screenshots'?61000:count*1000)
  const stopAt=Date.now()
  await page.getByRole('button',{name:'Stop',exact:true}).click()
  await openLatest(page)
  const last=page.getByRole('button',{name:mode==='screenshots'?'Play local Screenshots':'Play local Fast',exact:true})
  await last.waitFor({timeout:180000})
  const outputText=await page.locator('.recording-output > p').allTextContents()
  const data={mode,input:[width,height],quality,noise,captureText,outputText,stopToSavedMS:Date.now()-stopAt,wallMS:Date.now()-began,outputs:{}}
  for(const kind of mode==='both'?['Fast','Screenshots']:mode==='screenshots'?['Screenshots']:['Fast']){
   await page.getByRole('button',{name:'Play local '+kind,exact:true}).click()
   const video=page.getByLabel('Locally decrypted timelapse')
   await video.waitFor()
   await video.evaluate(v=>new Promise((resolve,reject)=>{if(v.readyState>=1)return resolve();v.onloadedmetadata=()=>resolve();v.onerror=()=>reject(Error('Encoded output playback failed'))}))
   const playback=await verifyPlayback(video)
   data.outputs[kind]=await video.evaluate(async v=>({duration:v.duration,width:v.videoWidth,height:v.videoHeight,bytes:Number((await fetch(v.currentSrc)).headers.get('content-length'))}))
   data.outputs[kind].playback=playback
   await page.getByRole('button',{name:'Close playback',exact:true}).click()
  }
  data.worker=await page.evaluate(()=>({streams:window.__streams,execs:window.__ops.filter(o=>o.type==='EXEC').length,execMS:window.__ops.filter(o=>o.type==='EXEC').reduce((n,o)=>n+o.ms,0),loadMS:window.__ops.filter(o=>o.type==='LOAD').reduce((n,o)=>n+o.ms,0),maxFrameBatchBytes:window.__maxFrameBatch,maxWriteBytes:window.__maxWrite}))
  assert.equal(data.worker.streams,1)
  assert.ok(data.worker.maxFrameBatchBytes<=16*1024*1024)
  if(mode!=='screenshots'){assert.ok(Math.abs(data.outputs.Fast.duration-count/30)<0.001);assert.equal(data.outputs.Fast.width,width===1920?1920:width)}
  if(mode==='both')assert.equal(data.outputs.Screenshots.duration,1)
  if(mode==='screenshots'){assert.equal(data.outputs.Screenshots.duration,1.5);assert.deepEqual([data.outputs.Screenshots.width,data.outputs.Screenshots.height],portrait?[480,720]:[width,height])}
  result.cases.push(data)
 }finally{await context.close()}
}
try{
 await runCase({mode:'both',width:640,height:360,count:60})
 await runCase({mode:'fast',width:1920,height:1080,quality:'high',count:10,noise:true})
 await runCase({mode:'screenshots',width:800,height:1200,count:3,portrait:true})
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[]);result.completed=true
}finally{await writeFile(evidenceURL('runtime-limits.json'),JSON.stringify(result,null,2));await browser.close()}
console.log(JSON.stringify(result))
