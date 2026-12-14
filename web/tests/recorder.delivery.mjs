import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import {browserExecutable,evidenceURL,origin,ownBrowser} from './support/browser-configuration.mjs'
import {chooseWorkspace,openLatest,overview} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {createRequire} from 'node:module'
import {writeFile,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'})),context=await browser.newContext({viewport:null})
const page=await context.newPage();page.setDefaultTimeout(20000)
const result={controlledIssuer:true,controlledSource:true,realGoPostgreSQLRiver:true,groups:[],network:[],errors:[],expectedHTTP:[]}
page.on('pageerror',e=>result.errors.push(e.message));page.on('console',m=>{if(m.type()==='error'){if(/Failed to load resource|Failed to fetch|ERR_INTERNET_DISCONNECTED/.test(m.text()))result.expectedHTTP.push(m.text());else result.errors.push(m.text())}})
page.on('response',r=>result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()}))
await installControlledFolder(context);await context.addInitScript(()=>{
 document.addEventListener('click',event=>{if(event.target.closest('button')?.textContent.trim()==='Stop')window.__deliveryStopClick=performance.now()},true)
 Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);const s=c.captureStream(5);for(const track of s.getTracks()){const stop=track.stop.bind(track);track.stop=()=>{window.__deliveryStoppedAt=performance.now();stop()}}window.__deliverySource=s;return s}})
})
let release
try{
 await page.goto(origin+'/__fixture/session').catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e});await page.goto(origin);await chooseWorkspace(page,'Real API browser fixture')
 const vector=JSON.parse(await readFile(new URL('../../server/internal/encryptedmedia/testdata/stopped-v1.json',import.meta.url),'utf8'))
 result.golden=await page.evaluate(async v=>{const bytes=Uint8Array.from(v.transcript_hex.match(/../g),s=>parseInt(s,16)),sig=Uint8Array.from(atob(v.signature.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0)),key=await crypto.subtle.importKey('jwk',v.public_key,'Ed25519',false,['verify']);const valid=await crypto.subtle.verify('Ed25519',key,sig,bytes);bytes[bytes.length-1]^=1;return {valid,tamperRejected:!await crypto.subtle.verify('Ed25519',key,sig,bytes)}},vector)
 assert.deepEqual(result.golden,{valid:true,tamperRejected:true})
 await page.getByRole('button',{name:'Enable encrypted uploads',exact:true}).click()
 await page.getByLabel('Mode',{exact:true}).selectOption('both');await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click();await page.getByRole('button',{name:'Pause',exact:true}).waitFor();await page.waitForTimeout(2200)
 const recordPath=result.network.find(r=>r.path.endsWith('/capture')).path.slice(0,-8),recordId=recordPath.split('/').at(-1)
 assert.equal(result.network.some(r=>r.path.includes('/uploads')||r.path.includes('/encrypted-uploads')),false)
 await context.setOffline(true);await page.getByRole('button',{name:'Stop',exact:true}).click();await openLatest(page,{recordingId:recordId});await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor();await page.getByRole('button',{name:'Play local Screenshots',exact:true}).waitFor()
 await page.getByRole('button',{name:'Upload Fast',exact:true}).click();await page.getByRole('button',{name:'Upload Screenshots',exact:true}).click()
 for(let i=0;i<100;i++){
  result.queued=await page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('screen-track-recorder-v1');r.onsuccess=()=>{const db=r.result,tx=db.transaction('delivery'),q=tx.objectStore('delivery').getAll();q.onsuccess=()=>resolve(q.result.map(s=>({queuedFast:!!s.outputs.fast?.queued,queuedScreenshots:!!s.outputs.screenshots?.queued,received:Object.values(s.outputs).filter(w=>w.progress.state==='received').length})));tx.oncomplete=()=>db.close()};r.onerror=reject}))
  if(result.queued.some(q=>q.queuedFast&&q.queuedScreenshots&&q.received===0))break
  await page.waitForTimeout(50)
 }
 assert.ok(result.queued.some(q=>q.queuedFast&&q.queuedScreenshots&&q.received===0))
 result.groups.push('offline Stop commits both encrypted finals before explicit durable Upload intents; no live/sample upload')
 // The app has no offline service worker. Restore static asset access while
 // keeping the API unavailable, so reload tests recovery rather than a browser
 // error document which cannot execute application code.
 const unavailable=route=>route.abort('internetdisconnected')
 await page.route('**/api/v1/**',unavailable);await context.setOffline(false)
 await page.reload();await page.getByRole('heading',{name:'We couldn’t check your session',exact:true}).waitFor()
 let requested;const entered=new Promise(r=>{requested=r}),gate=new Promise(r=>{release=r})
 await page.route('**/chunks/*',async route=>{requested();await gate;await route.continue().catch(()=>{})})
 await page.unroute('**/api/v1/**',unavailable);await page.getByRole('button',{name:'Check session again',exact:true}).click();await entered
 result.groups.push('offline reload and same-account restoration automatically resume persisted company queue without another Upload instruction')
 await overview(page);await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click();await page.getByRole('button',{name:'Pause',exact:true}).waitFor();await page.getByRole('button',{name:'Pause',exact:true}).click();await page.getByRole('button',{name:'Resume',exact:true}).click()
 const other=await context.newPage();await other.goto(origin);await other.getByRole('heading',{name:'Overview',exact:true}).waitFor()
 const started=Date.now();await page.getByRole('button',{name:'Stop',exact:true}).click();await page.waitForFunction(()=>window.__deliverySource.getTracks().every(t=>t.readyState==='ended'))
 result.browserActionMS=Date.now()-started;result.controlStopMS=await page.evaluate(()=>window.__deliveryStoppedAt-window.__deliveryStopClick);assert.ok(result.controlStopMS>=0&&result.controlStopMS<500)
 await other.close();release();await page.unroute('**/chunks/*')
 await openLatest(page,{recordingId:recordId});await page.getByRole('button',{name:'Play server copy',exact:true}).first().waitFor({timeout:120000});await page.getByRole('button',{name:'Play server copy',exact:true}).nth(1).waitFor({timeout:120000})
 result.groups.push('cross-tab worker lock and stalled older upload leave active Pause/Resume/Stop usable; both receipts verified')
 const details=await page.evaluate(async path=>(await fetch(path)).json(),recordPath)
 assert.equal(details.cloud_available,true);assert.equal(details.cloud_playable,false);assert.equal(details.mode,'both')
 await page.getByRole('button',{name:'Play server copy',exact:true}).first().click();result.playback=await verifyPlayback(page.getByLabel('Locally decrypted timelapse'))
 assert.ok(result.playback.ended&&result.playback.decodedFrames>0);assert.deepEqual(result.errors,[])
 await page.screenshot({path:fileURLToPath(evidenceURL('delivery-playback.png')),fullPage:true})
 result.groups.push('actual browser FFmpeg/E2EE server receipt and authorized client-decrypted playback, production layout and no application exceptions')
 await page.getByRole('button',{name:'Sign out',exact:true}).click()
 await page.waitForFunction(()=>!document.querySelector('#workspace-select'))
 const anonymous=await page.evaluate(async()=>(await fetch('/api/v1/me')).status);assert.equal(anonymous,401)
 await page.goto(origin+'/__fixture/session').catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e});await page.goto(origin);await chooseWorkspace(page,'Real API browser fixture')
 assert.equal(await page.locator('a[href*="recording='+recordId+'"]').count(),0)
 assert.equal(await page.getByLabel('Locally decrypted timelapse').count(),0)
 result.groups.push('confirmed logout returns401 and a different account sees no prior private recording/playback or queue state')
}finally{release?.();result.alerts=await page.getByRole('alert').allTextContents().catch(()=>[]);await context.setOffline(false);await writeFile(evidenceURL('delivery.json'),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify({groups:result.groups,errors:result.errors,controlStopMS:result.controlStopMS}))
