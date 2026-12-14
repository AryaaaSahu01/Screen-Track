import {prepareRecordingFolder} from './support/controlled-folder.mjs'
import {openLatest,overview,deviceOptions} from './support/ui-navigation.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:true}))
const result={controlled:true,groups:[],pageErrors:[],expectedHTTP:[],unexpectedConsole:[]}
const baseUser={id:'11111111-1111-4111-8111-111111111111',email:'fault@example.test',display_name:'Fault fixture',elevated:false}
async function fixture({folder=false,badWasm=0,encoderFailures=0,holdCore=false,holdFolder=false}={}){
 const context=await browser.newContext({viewport:{width:1366,height:768}})
 let user={...baseUser},failure=false,wasm=0,releaseCore,coreReady
 const coreGate=new Promise(resolve=>{releaseCore=resolve}),coreSeen=new Promise(resolve=>{coreReady=resolve})
 await context.route('**/*',async r=>{
  const url=new URL(r.request().url())
  if(url.origin!==origin)return r.abort()
  if(url.pathname.endsWith('.wasm')&&holdCore){coreReady();await coreGate}
  if(url.pathname.endsWith('.wasm')&&wasm++<badWasm)return r.fulfill({contentType:'application/wasm',body:Buffer.from([1,2,3,4])})
  if(!url.pathname.startsWith('/api/'))return r.continue()
  const workspace={id:'22222222-2222-4222-8222-222222222222',name:'Fault fixture personal',owner_id:user.id,kind:'personal',time_zone:'UTC',role:'owner',created_at:new Date().toISOString()}
  if(url.pathname==='/api/v1/recordings/summary')return r.fulfill({json:{visible_business_sessions:0}})
  if(url.pathname==='/api/v1/me/signing-keys')return r.fulfill({json:{items:[]}})
  if(url.pathname==='/api/v1/me')return r.fulfill({status:failure?503:200,json:failure?{code:'unavailable',message:'Controlled service failure'}:user})
  return r.fulfill({json:url.pathname==='/api/v1/workspaces'?{items:[workspace]}:workspace})
 })
 await context.addInitScript(({encoderFailures,holdFolder})=>{
  window.__stoppedTracks=0
  const stopTrack=MediaStreamTrack.prototype.stop
  MediaStreamTrack.prototype.stop=function(){window.__stoppedTracks++;return stopTrack.call(this)}
  let failed=0
  const NativeWorker=window.Worker
  window.Worker=class extends NativeWorker{
   postMessage(message,transfer){
    if(message?.type==='EXEC'&&message.data.args.includes('frame%03d.jpg')&&message.data.args[message.data.args.indexOf('-framerate')+1]==='30'&&failed++<encoderFailures){
     queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:{id:message.id,type:'ERROR',data:'Controlled encoder failure'}})));return
    }
    super.postMessage(message,transfer)
   }
  }

  const estimate=navigator.storage.estimate.bind(navigator.storage)
  navigator.storage.estimate=()=>window.__full?Promise.resolve({quota:1,usage:1}):estimate()
  const permission=FileSystemHandle.prototype.queryPermission,request=FileSystemHandle.prototype.requestPermission
  FileSystemHandle.prototype.queryPermission=function(o){return window.__deny?Promise.resolve('denied'):permission.call(this,o)}
  FileSystemHandle.prototype.requestPermission=function(o){return window.__deny?Promise.resolve('denied'):request.call(this,o)}
  window.showDirectoryPicker=async()=>{if(holdFolder)await new Promise(resolve=>{window.__releaseFolder=resolve});return (await navigator.storage.getDirectory()).getDirectoryHandle('controlled-folder-fixture',{create:true})}
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{
   const c=document.createElement('canvas');[c.width,c.height]=window.__size||[640,360];const g=c.getContext('2d');g.fillStyle='#3155a6';g.fillRect(0,0,c.width,c.height);return c.captureStream(5)
  }})
 },{encoderFailures,holdFolder})
 const page=await context.newPage();page.setDefaultTimeout(20000);page.on('dialog',d=>d.accept())
 page.on('pageerror',e=>result.pageErrors.push(e.message))
 page.on('console',m=>{if(m.type()==='error'){if(/503|WebAssembly|wasm|CompileError|Aborted/.test(m.text()))result.expectedHTTP.push(m.text().slice(0,250));else result.unexpectedConsole.push(m.text())}})
 await page.goto(origin);await page.getByRole('heading',{name:'Start a session'}).waitFor()
 if(folder){await deviceOptions(page);await page.getByRole('button',{name:'Choose folder',exact:true}).click()}
 return {context,page,releaseCore,coreSeen,account:(id)=>{user={...user,id,display_name:id===baseUser.id?'Fault fixture':'Changed account fixture'}},failure:(value)=>{failure=value}}
}
async function start(page){await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click();await page.getByRole('button',{name:'Pause',exact:true}).waitFor();await page.waitForTimeout(1200)}
try{
 let f=await fixture({holdFolder:true})
 try{
  await deviceOptions(f.page);await f.page.getByRole('button',{name:'Choose folder',exact:true}).click()
  f.account('44444444-4444-4444-8444-444444444444')
  await f.page.evaluate(()=>{const c=new BroadcastChannel('screen-track.session');c.postMessage('session-changed');c.close()})
  await f.page.getByText('Changed account fixture',{exact:true}).waitFor()
  await f.page.evaluate(()=>window.__releaseFolder());await f.page.waitForTimeout(250)
  assert.equal(await f.page.locator('.destination-row').getByText('Choose a save folder',{exact:true}).count(),1,'a pending folder selection must not become another account destination')
  result.groups.push('pending folder selection cannot be reassigned to another account')
 }finally{await f.context.close()}
 f=await fixture({holdCore:true})
 try{
  await prepareRecordingFolder(f.page);await f.page.getByRole('button',{name:'Start recording',exact:true}).click();await f.coreSeen
  f.account('44444444-4444-4444-8444-444444444444')
  const changed=f.page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/me')
  await f.page.evaluate(()=>{const c=new BroadcastChannel('screen-track.session');c.postMessage('session-changed');c.close()});await changed
  await f.page.getByRole('button',{name:'Start recording',exact:true}).waitFor()
  await f.page.waitForTimeout(200)
  assert.ok(await f.page.evaluate(()=>window.__stoppedTracks>0),'confirmed account change must stop a permission-granted preparing stream immediately')
  f.releaseCore();result.groups.push('account switch during encoder preparation immediately stops the granted stream and fences the old intent')
 }finally{f.releaseCore();await f.context.close()}
 f=await fixture({folder:true})
 try{
  await start(f.page)
  await f.page.evaluate(()=>window.__deny=true)
  await f.page.getByRole('button',{name:'Resume',exact:true}).waitFor()
  assert.match(await f.page.getByLabel('Current recording').innerText(),/Folder permission/)
  await f.page.getByRole('button',{name:'Resume',exact:true}).click()
  await f.page.getByRole('alert').waitFor()
  await f.page.evaluate(()=>window.__deny=false)
  await f.page.getByRole('button',{name:'Resume',exact:true}).click()
  await f.page.getByRole('button',{name:'Stop',exact:true}).click()
  await openLatest(f.page)
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
  const recovery=await f.page.evaluate(async()=>{
   const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('screen-track-recorder-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})
   const rows=await new Promise(resolve=>{const q=db.transaction('records').objectStore('records').getAll();q.onsuccess=()=>resolve(q.result)})
   const row=rows[0],accountDir=await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('controlled-folder-fixture')).getDirectoryHandle('Screen-Track')).getDirectoryHandle(row.account)
   const file=await (await accountDir.getFileHandle(row.id+'.strecord')).getFile()
   await new Promise((resolve,reject)=>{const tx=db.transaction('records','readwrite');tx.objectStore('records').delete(row.key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)})
   return {bytes:[...new Uint8Array(await file.arrayBuffer())],account:row.account}
  })
  await f.page.reload();await overview(f.page)
  await f.page.getByText('No recordings in this view yet.',{exact:true}).waitFor()
  await deviceOptions(f.page);await f.page.getByText('Open recovery manifest',{exact:true}).click()
  const importFile=f.page.getByLabel('Trusted recovery manifest (.strecord)',{exact:true})
  await importFile.setInputFiles({name:'recovery.strecord',mimeType:'application/octet-stream',buffer:Buffer.from(recovery.bytes)})
  await openLatest(f.page);await deviceOptions(f.page);await f.page.getByText('Open recovery manifest',{exact:true}).click()
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
  const corrupt=Buffer.from(recovery.bytes);corrupt[corrupt.length-1]^=1
  await importFile.setInputFiles({name:'tampered.strecord',mimeType:'application/octet-stream',buffer:corrupt})
  await f.page.getByRole('alert').filter({hasText:/checksum|signature|identity/}).waitFor()
  assert.equal(await f.page.getByRole('button',{name:'Play local Fast',exact:true}).count(),1)
  f.account('44444444-4444-4444-8444-444444444444');await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await overview(f.page);await f.page.getByText('No recordings in this view yet.',{exact:true}).waitFor()
  await deviceOptions(f.page);await f.page.getByText('Open recovery manifest',{exact:true}).click()
  await importFile.setInputFiles({name:'other-account.strecord',mimeType:'application/octet-stream',buffer:Buffer.from(recovery.bytes)})
  await f.page.getByRole('alert').filter({hasText:/another account/}).waitFor()
  f.account(baseUser.id);await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await openLatest(f.page)
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
  result.groups.push('encrypted folder manifest reimports after index loss; tampering and another account rejected without deleting valid local files')
  result.groups.push('controlled folder permission loss pauses; original encrypted files and destination retained; permission recovery succeeds')
 }finally{await f.context.close()}
 f=await fixture()
 try{
  await start(f.page);await f.page.evaluate(()=>window.__full=true)
  await f.page.getByRole('button',{name:'Resume',exact:true}).waitFor()
  assert.match(await f.page.getByLabel('Current recording').innerText(),/nearly full/)
  await f.page.getByRole('button',{name:'Stop',exact:true}).click()
  await f.page.waitForTimeout(500)
  await f.page.evaluate(()=>window.__full=false)
  await f.page.reload();await openLatest(f.page)
  await f.page.getByRole('button',{name:'Finish saved samples',exact:true}).first().click()
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
  result.groups.push('controlled exhausted quota rejects uncommitted writes; reload and retained samples recover')
 }finally{await f.context.close()}
 f=await fixture()
 try{
  await start(f.page);await f.page.reload();await openLatest(f.page)
  await f.page.getByRole('button',{name:'Resume with new screen permission',exact:true}).waitFor()
  assert.match(await f.page.locator('.recording-detail').innerText(),/did not continue while closed/)
  await f.page.getByRole('button',{name:'Resume with new screen permission',exact:true}).click()
  await f.page.getByRole('button',{name:'Pause',exact:true}).waitFor()
  await f.page.waitForTimeout(1300)
  f.failure(true);await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await f.page.getByRole('heading',{name:'We couldn’t check your session'}).waitFor()
  assert.equal(await f.page.getByRole('button',{name:'Pause',exact:true}).count(),1)
  f.failure(false);await f.page.getByRole('button',{name:'Check session again',exact:true}).click()
  await overview(f.page)
  await f.page.getByRole('heading',{name:'Start a session'}).waitFor()
  f.account('44444444-4444-4444-8444-444444444444');await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await overview(f.page)
  await f.page.getByRole('heading',{name:'Start a session'}).waitFor()
  await f.page.waitForTimeout(1500)
  assert.equal(await f.page.getByLabel('Current recording').count(),0)
  assert.equal(await f.page.getByRole('button',{name:'Play local Fast',exact:true}).count(),0)
  f.account(baseUser.id);await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await openLatest(f.page)
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor()
  result.groups.push('durable reopen/resume; session503 retains engine; confirmed account change seals/hides previous account and preserves its encrypted recovery')
 }finally{await f.context.close()}
 f=await fixture({encoderFailures:2})
 try{
  await f.page.getByLabel('Mode',{exact:true}).selectOption('both');await start(f.page)
  await f.page.getByRole('button',{name:'Resume',exact:true}).waitFor({timeout:30000})
  await f.page.getByRole('button',{name:'Stop',exact:true}).click()
  await openLatest(f.page)
  await f.page.getByRole('button',{name:'Play local Screenshots',exact:true}).waitFor({timeout:120000})
  assert.equal(await f.page.getByRole('button',{name:'Play local Fast',exact:true}).count(),0)
  await f.page.getByRole('button',{name:'Retry unfinished artifact',exact:true}).click()
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:120000})
  assert.equal(await f.page.getByRole('button',{name:'Play local Screenshots',exact:true}).count(),1)
  result.groups.push('controlled worker failures retain Fast encrypted inputs and independent Screenshot final; retry completes Fast without deleting Screenshot')
 }finally{await f.context.close()}
 assert.deepEqual(result.pageErrors,[])
 assert.deepEqual(result.unexpectedConsole,[])
}finally{await writeFile(evidenceURL('faults.json'),JSON.stringify(result,null,2));await browser.close()}
console.log(JSON.stringify(result))
