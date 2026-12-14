import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import {openLatest,overview,chooseWorkspace} from './support/ui-navigation.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:true}))
const context=await browser.newContext({viewport:{width:1366,height:768}}),page=await context.newPage()
const result={realBackend:true,controlledIssuer:true,controlledScreen:true,leaseTTLSeconds:8,groups:[],expectedFailures:[],pageErrors:[],metrics:{},network:[],visibleErrors:[]}
page.setDefaultTimeout(20000);page.on('pageerror',e=>result.pageErrors.push(e.message))
page.on('response',r=>{const path=new URL(r.url()).pathname;result.network.push({method:r.request().method(),path,status:r.status()})})
page.on('requestfailed',r=>result.expectedFailures.push({method:r.method(),path:new URL(r.url()).pathname}))
await installControlledFolder(context);await context.addInitScript(()=>{
 const original=window.fetch.bind(window);window.__admissionAttempts=[];let lost=false
 window.fetch=async(input,init)=>{const response=await original(input,init);if(String(input).endsWith('/admit-stopped')){window.__admissionAttempts.push(JSON.parse(init.body).claim.request_id);if(response.ok&&!lost){lost=true;throw new TypeError('Controlled stopped-admission acknowledgement loss')}}return response}
 Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);return c.captureStream(5)}})})
try{
 await page.goto(origin+'/__fixture/session').catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e});await page.goto(origin)
 await chooseWorkspace(page,'Real API browser fixture')
 await page.getByRole('button',{name:'Enable encrypted uploads',exact:true}).click()
 await page.getByLabel('Mode',{exact:true}).selectOption('both');await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click()
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 await page.waitForTimeout(1600)
 await context.setOffline(true)
 await page.waitForTimeout(8000)
 await page.getByText('Pending company admission — local only. Stop and save locally, then choose Upload to request admission.',{exact:true}).waitFor()
 // The expired admitted recording must be finalized with already available local encoder assets.
 const admittedId=result.network.find(r=>r.method==='PUT'&&r.path.endsWith('/capture')).path.split('/').at(-2);result.metrics.admittedId=admittedId
 await openLatest(page,{recordingId:admittedId})
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:15000})
 result.groups.push('real lease expiry seals old admitted record and starts distinct pending local identity in original destination')
 await page.getByRole('button',{name:'Stop',exact:true}).click()
 await overview(page);await openLatest(page)
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
 const pendingId=new URL(page.url()).searchParams.get('recording');assert.ok(pendingId&&pendingId!==admittedId)
 await page.getByRole('button',{name:'Upload Fast',exact:true}).click()
 await page.getByText(/Queued for company upload|Waiting for connection/).first().waitFor()
 // A controlled permanent denial must retain the queue without automatic replay.
 let deniedAdmissions=0
 await page.route('**/admit-stopped',async route=>{deniedAdmissions++;await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'signing_key_inactive',message:'Controlled device authorization denial',request_id:'controlled-denial'})})})
 await context.setOffline(false)
 await page.getByText('Controlled device authorization denial',{exact:false}).first().waitFor()
 await page.waitForTimeout(3500);assert.equal(deniedAdmissions,1)
 await page.unroute('**/admit-stopped')
 await page.getByRole('button',{name:'Upload Fast',exact:true}).click()
 await page.getByRole('button',{name:'Play server copy',exact:true}).first().waitFor({timeout:120000})
 await page.getByRole('button',{name:'Upload Screenshots',exact:true}).click()
 await page.getByRole('button',{name:'Play server copy',exact:true}).nth(1).waitFor({timeout:120000})
 const verification=await page.evaluate(async({oldId,newId})=>{
  const w=new URL(location.href).searchParams.get('workspace'),base='/api/v1/workspaces/'+w+'/recordings/'
  const old=await(await fetch(base+oldId)).json(),current=await(await fetch(base+newId)).json(),summary=await(await fetch('/api/v1/recordings/summary')).json()
  return {old:{id:old.id,status:old.status,origin:old.admission_kind,active:old.active_ms},current:{id:current.id,origin:current.admission_kind,active:current.active_ms,mode:current.mode,captured:current.client_started_at,accounted:current.started_at,available:current.cloud_available,playable:current.cloud_playable},count:summary.visible_business_sessions,attempts:window.__admissionAttempts}
 },{oldId:admittedId,newId:pendingId})
 assert.equal(verification.old.id,admittedId);assert.equal(verification.old.origin,'live')
 assert.equal(verification.current.origin,'stopped');assert.equal(verification.current.mode,'both');assert.ok(verification.current.active>0)
 assert.equal(verification.current.available,true);assert.equal(verification.current.playable,false);assert.equal(verification.count,2)
 assert.ok(verification.attempts.length>=2);assert.equal(new Set(verification.attempts).size,1)
 result.metrics.admission={distinctId:true,oldOrigin:verification.old.origin,newOrigin:verification.current.origin,bothCountOnce:true,stableRetry:true,active:verification.current.active,captureBeforeAccounting:Date.parse(verification.current.captured)<=Date.parse(verification.current.accounted)}
 result.groups.push('controlled permanent denial retains local queue until explicit retry; actual stopped Both admission then survives lost acknowledgement with stable identity and no lease resurrection')
 assert.deepEqual(result.pageErrors,[])
}finally{result.visibleErrors=await page.getByRole('alert').allTextContents().catch(()=>[]);await context.setOffline(false);await writeFile(evidenceURL('lease-expiry.json'),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify(result))
