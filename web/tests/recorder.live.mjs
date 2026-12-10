import {openLatest,overview,chooseWorkspace} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'}))
const context=await browser.newContext({viewport:null})
const out=evidenceURL()
const result={controlledSignedIssuer:true,realAPI:true,realRiver:true,controlledScreen:true,network:[],expectedHTTP:[],errors:[],groups:[],metrics:{}}
const page=await context.newPage();page.setDefaultTimeout(15000)
page.on('pageerror',e=>result.errors.push(e.message))
page.on('console',m=>{if(m.type()==='error'){if(m.text().startsWith('Failed to load resource: the server responded with a status of 401')||m.text().startsWith('Failed to load resource: the server responded with a status of 404')&&result.network.some(r=>r.status===404&&r.path.endsWith('/encryption')))result.expectedHTTP.push(m.text());else result.errors.push(m.text())}})
page.on('response',r=>result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()}))
await context.addInitScript(()=>{
 const originalFetch=window.fetch.bind(window);window.__captureAttempts=[];window.__chunkAttempts=[];let lostCapture=false,lostChunk=false
 window.fetch=async(input,init)=>{const url=String(input),response=await originalFetch(input,init);if(init?.method==='PUT'&&url.endsWith('/capture')){window.__captureAttempts.push({path:url,...JSON.parse(init.body)});if(response.ok&&!lostCapture&&!window.__skipAck){lostCapture=true;throw new TypeError('Controlled capture acknowledgement loss')}}if(init?.method==='PUT'&&url.includes('/chunks/')){window.__chunkAttempts.push({path:url,id:init.headers['X-Upload-Request-ID']});if(response.ok&&window.__holdUpload){window.__resumeReady=true;return new Promise(()=>{})}if(response.ok&&!lostChunk&&!window.__skipAck){lostChunk=true;throw new TypeError('Controlled chunk acknowledgement loss')}}return response}
 Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;const g=c.getContext('2d');g.fillStyle='#3155a6';g.fillRect(0,0,640,360);const source=c.captureStream(5);window.__activeSource=source;return source}})})
try{
 await page.goto(origin+'/__fixture/session').catch(error=>{if(!error.message.includes('ERR_ABORTED'))throw error});await page.goto(origin)
 await chooseWorkspace(page,'Real API browser fixture')
 await page.getByRole('button',{name:'Enable encrypted uploads',exact:true}).click()
 await page.getByRole('button',{name:'Start recording',exact:true}).waitFor({state:'visible'})
 await page.getByLabel('Mode',{exact:true}).selectOption('both')
 await page.getByRole('button',{name:'Start recording',exact:true}).click()
 await openLatest(page)
 await page.getByRole('button',{name:'Resume with new screen permission',exact:true}).waitFor()
 await page.getByRole('button',{name:'Resume with new screen permission',exact:true}).click()
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 const retry=await page.evaluate(()=>({sameCaptureID:window.__captureAttempts.length===2&&window.__captureAttempts[0].capture_id===window.__captureAttempts[1].capture_id,sameRecordingID:window.__captureAttempts[0].path===window.__captureAttempts[1].path}))
 assert.deepEqual(retry,{sameCaptureID:true,sameRecordingID:true});result.retry=retry
 result.groups.push('real account-bound signing-key proof and business capture admission')
 await page.waitForTimeout(4200)
 await page.getByRole('button',{name:'Stop',exact:true}).click()
 await page.getByRole('button',{name:'Upload Fast',exact:true}).waitFor({timeout:120000})
 await page.evaluate(()=>{window.__holdUpload=true})
 await page.getByRole('button',{name:'Upload Fast',exact:true}).click()
 await page.waitForFunction(()=>window.__resumeReady===true)
 const progressPath=result.network.find(r=>r.path.includes('/chunks/')).path.split('/chunks/')[0]
 const progress=await page.evaluate(async path=>(await fetch(path)).json(),progressPath)
 assert.ok(progress.received_bytes>0&&progress.received_bytes<progress.total_bytes)
 result.resume={authoritativeOffsetBeforeReload:progress.received_bytes,totalCiphertextBytes:progress.total_bytes}
 await page.reload();await page.getByRole('button',{name:'Upload Fast',exact:true}).waitFor()
 assert.match(await page.locator('.recording-output').first().innerText(),/Waiting for connection/,'interrupted upload must not claim it is still transmitting after reopen')
 await page.getByRole('button',{name:'Upload Fast',exact:true}).click()
 await page.getByRole('button',{name:'Play server copy',exact:true}).waitFor({timeout:120000})
 await page.locator('.server-artifacts').getByText('Received by server · ciphertext signature verified',{exact:true}).first().waitFor()
 result.groups.push('browser reload during a partially committed real upload preserves ciphertext and resumes at authoritative server offset')
 result.groups.push('actual FFmpeg output encrypted locally, real finalize/intake/chunks/complete/River signature availability')
 const recordingPath=result.network.find(r=>r.path.endsWith('/capture')&&r.method==='PUT').path.slice(0,-8)
 const first=await page.evaluate(async path=>(await fetch(path)).json(),recordingPath)
 assert.equal(first.cloud_available,false);assert.equal(first.cloud_playable,false)
 await page.getByRole('button',{name:'Upload Screenshots',exact:true}).click()
 await page.getByRole('button',{name:'Play server copy',exact:true}).nth(1).waitFor({timeout:120000})
 await page.waitForFunction(()=>[...document.querySelectorAll('.server-artifacts .recording-output')].filter(e=>e.innerText.includes('Received by server · ciphertext signature verified')).length===2)
 const both=await page.evaluate(async path=>(await fetch(path)).json(),recordingPath)
 assert.equal(both.cloud_available,true);assert.equal(both.cloud_playable,false);assert.equal(both.active_ms,first.active_ms)
 result.retry.chunkAcknowledgementRecovered=await page.evaluate(()=>window.__chunkAttempts.length>1&&window.__chunkAttempts[0].id===window.__chunkAttempts[1].id&&window.__chunkAttempts[0].path===window.__chunkAttempts[1].path)
 assert.ok(result.retry.chunkAcknowledgementRecovered)
 result.quota={activeMs:both.active_ms,unchangedByBothUploads:both.active_ms===first.active_ms,cloudAvailableAfterBoth:both.cloud_available,cloudPlayable:both.cloud_playable}
 result.groups.push('lost capture/chunk acknowledgements reuse persisted IDs; Both availability requires both real artifacts, unchanged active-time total')
 await page.getByRole('button',{name:'Play server copy',exact:true}).first().click()
 const video=page.getByLabel('Locally decrypted timelapse')
 await video.waitFor()
 await video.evaluate(v=>new Promise((resolve,reject)=>{if(v.readyState>=1)return resolve();v.onloadedmetadata=()=>resolve();v.onerror=()=>reject(Error('Server playback failed'))}))
 result.playback=await verifyPlayback(video)
 result.metrics=await video.evaluate(v=>({duration:v.duration,width:v.videoWidth,height:v.videoHeight}))
 result.groups.push('authenticated ciphertext delivery and successful client-decrypted server playback')
 assert.ok(result.metrics.duration>0)
 assert.ok(result.network.some(r=>r.path.endsWith('/encrypted-uploads')&&r.status===201))
 assert.ok(result.network.some(r=>r.path.endsWith('/complete')&&r.status===202))
 assert.ok(result.network.some(r=>r.path.endsWith('/media/fast')&&r.status===200))
 // The real owner-only audit API proves server-side authorization persistence;
 // a decoded browser video alone cannot prove this boundary.
 const audit=await page.evaluate(async path=>{
  const me=await(await fetch('/api/v1/me')).json()
  const response=await fetch(path.split('/recordings/')[0]+'/audit?limit=100')
  const data=await response.json()
  return {status:response.status,actor:me.id,events:data.items}
 },recordingPath)
 assert.equal(audit.status,200)
 const fastID=progressPath.split('/').at(-1)
 const reads=audit.events.filter(e=>e.action==='media.read_authorized'&&e.target_id===fastID)
 const descriptors=audit.events.filter(e=>e.action==='media.descriptor_read_authorized'&&e.target_id===fastID)
 assert.ok(reads.length>=1&&descriptors.length>=1)
 assert.ok([...reads,...descriptors].every(e=>e.actor_id===audit.actor&&e.subject_id===audit.actor))
 const acceptedReads=result.network.filter(r=>['GET','HEAD'].includes(r.method)&&r.path===recordingPath+'/media/fast'&&[200,206,304,412,416].includes(r.status))
 assert.equal(reads.length,acceptedReads.length,'one authorization event per actual external byte request')
 result.audit={byteAuthorizations:reads.length,descriptorAuthorizations:descriptors.length,actorAndSubjectBound:true,uploadTargetBound:true}
 result.groups.push('real private ciphertext playback and receipt have durable actor/workspace/upload/subject authorization audits, not watched/export receipts')
 assert.deepEqual(result.errors,[])
 await page.screenshot({path:fileURLToPath(new URL('real-api-playback.png',out)),fullPage:true})
 await page.getByRole('button',{name:'Close playback',exact:true}).click();await page.reload()
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
 await page.getByRole('button',{name:'Enable encrypted uploads',exact:true}).waitFor({state:'detached'})
 assert.equal(await page.getByRole('button',{name:'Enable encrypted uploads',exact:true}).count(),0,'enrolled device must restore trust without requesting new MFA enrollment')
 result.groups.push('enrolled device restored after reload without silent replacement or redundant MFA enrollment')
 await page.evaluate(()=>{window.__skipAck=true})
 // Stalled playback uses production service/UI against a real previously uploaded copy.
 await overview(page)
 await page.getByRole('button',{name:'Start recording',exact:true}).click()
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 await openLatest(page)
 let releasePlayback,playbackRequested
 const playbackGate=new Promise(resolve=>{releasePlayback=resolve}),requested=new Promise(resolve=>{playbackRequested=resolve})
 const intercept=async route=>{playbackRequested();await playbackGate;await route.continue().catch(()=>{})}
 await page.route('**/media/*/encryption',intercept)
 try{
  await page.getByRole('button',{name:'Play server copy',exact:true}).first().click();await requested
  await page.getByRole('button',{name:'Cancel playback',exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Pause',exact:true}).isEnabled(),true)
  assert.equal(await page.getByRole('button',{name:'Stop',exact:true}).isEnabled(),true)
  await page.getByRole('button',{name:'Pause',exact:true}).click()
  await page.getByRole('button',{name:'Resume',exact:true}).waitFor()
  const stoppedAt=Date.now()
  await page.getByRole('button',{name:'Stop',exact:true}).click()
  assert.ok(await page.evaluate(()=>window.__activeSource.getTracks().every(t=>t.readyState==='ended')))
  result.metrics.stalledPlaybackStopMS=Date.now()-stoppedAt
  await page.getByRole('button',{name:'Cancel playback',exact:true}).waitFor({state:'detached'})
 }finally{releasePlayback();await page.unroute('**/media/*/encryption',intercept)}
 await overview(page)
 await page.getByRole('button',{name:'Start recording',exact:true}).waitFor()
 await page.getByRole('button',{name:'Start recording',exact:true}).waitFor({state:'visible'})
 result.groups.push('rendered Pause/Stop remain usable during stalled real-server playback; Stop promptly ends capture and cancels playback')
 await page.evaluate(()=>{window.__skipAck=true})
 await page.getByRole('button',{name:'Start recording',exact:true}).click()
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor();await page.waitForTimeout(1200)
 assert.equal(await page.evaluate(async()=> (await fetch('/api/v1/auth/logout',{method:'POST'})).status),204)
 await page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
 assert.equal(await page.getByLabel('Current recording').count(),0)
 assert.ok(await page.evaluate(()=>window.__activeSource.getTracks().every(t=>t.readyState==='ended')))
 assert.equal(await page.evaluate(async()=> (await fetch('/api/v1/me')).status),401)
 await page.waitForTimeout(700)
 result.expiredLocal=await page.evaluate(async()=>{const db=await new Promise(resolve=>{const q=indexedDB.open('screen-track-recorder-v1');q.onsuccess=()=>resolve(q.result)});const rows=await new Promise(resolve=>{const q=db.transaction('records').objectStore('records').getAll();q.onsuccess=()=>resolve(q.result)});let encrypted=true;for(const r of rows)encrypted&&=new TextDecoder().decode(await r.blob.slice(0,4).arrayBuffer())==='STE1';return {records:rows.length,encrypted}})
 assert.ok(result.expiredLocal.records>=2&&result.expiredLocal.encrypted)
 result.groups.push('real media401 expires shell, stops source immediately and retains encrypted local recovery with unauthenticated API401')
 assert.deepEqual(result.errors,[])
}finally{await writeFile(new URL('real-api-browser.json',out),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify({groups:result.groups,metrics:result.metrics,errors:result.errors}))
