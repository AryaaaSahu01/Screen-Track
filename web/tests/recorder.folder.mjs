import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import {openLatest,overview} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const native=process.env.RECORDER_NATIVE_FOLDER==='1'
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:!native})),context=await browser.newContext({viewport:native?null:{width:1366,height:768}})
const user={id:'11111111-1111-4111-8111-111111111111',email:'folder@example.test',display_name:'Folder fixture',elevated:false}
const workspace={id:'22222222-2222-4222-8222-222222222222',owner_id:user.id,name:'Personal fixture',kind:'personal',role:'owner',time_zone:'UTC',created_at:new Date().toISOString()}
const result={controlledIdentity:true,controlledSource:true,controlledPicker:!native,nativePickerRequested:native,nativeDirectoryConsent:false,realBrowserFilesystem:true,realFFmpeg:true,groups:[],outputs:[],errors:[],external:[]}
if(!native)await installControlledFolder(context)
await context.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);return c.captureStream(5)}})})
await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin){result.external.push(u.origin);return route.abort()}if(!u.pathname.startsWith('/api/'))return route.continue();return route.fulfill({json:u.pathname==='/api/v1/me'?user:u.pathname==='/api/v1/me/signing-keys'?{items:[]}:u.pathname==='/api/v1/workspaces'?{items:[workspace]}:u.pathname==='/api/v1/recordings/summary'?{visible_business_sessions:0}:workspace})})
const page=await context.newPage();page.setDefaultTimeout(native?180000:15000);page.on('pageerror',e=>result.errors.push(e.message))
try{
 await page.goto(origin);await prepareRecordingFolder(page)
 const selected=await page.evaluate(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('screen-track-recorder-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const tx=db.transaction('settings');return new Promise(resolve=>{const q=tx.objectStore('settings').get('11111111-1111-4111-8111-111111111111');q.onsuccess=()=>resolve(!!q.result.directory)})});assert.equal(selected,true);result.nativeDirectoryConsent=native
 for(let index=0;index<3;index++){
  if(index){await overview(page);if(index===2){await page.reload();await page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()}}
  await page.getByLabel('Mode',{exact:true}).selectOption('both')
  await page.getByRole('button',{name:'Start recording',exact:true}).click();await page.getByRole('button',{name:'Pause',exact:true}).waitFor();await page.waitForTimeout(1250)
  await page.getByRole('button',{name:'Stop',exact:true}).click();await openLatest(page)
  await page.getByRole('button',{name:'Play local Screenshots',exact:true}).waitFor({timeout:60000})
  for(const kind of ['Fast','Screenshots']){await page.getByRole('button',{name:'Play local '+kind,exact:true}).click();const playback=await verifyPlayback(page.getByLabel('Locally decrypted timelapse',{exact:true}));assert.equal(playback.ended,true);result.outputs.push({index,kind,playback});await page.getByRole('button',{name:'Close playback',exact:true}).click()}
 }
 result.files=await page.evaluate(async()=>{
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('screen-track-recorder-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
  const folder=await new Promise(resolve=>{const q=db.transaction('settings').objectStore('settings').get('11111111-1111-4111-8111-111111111111');q.onsuccess=()=>resolve(q.result.directory)})
  const account=await (await folder.getDirectoryHandle('Screen-Track')).getDirectoryHandle('11111111-1111-4111-8111-111111111111')
  const manifests=[],objects=[]
  for await(const [name,handle]of account.entries()){if(handle.kind==='file'){const file=await handle.getFile();manifests.push({encrypted:name.endsWith('.strecord'),size:file.size})}else{let count=0,total=0;for await(const [name,file]of handle.entries()){if(!name.endsWith('.ste'))throw Error('Unexpected nonencrypted object');count++;total+=(await file.getFile()).size}objects.push({count,total})}}
  return {manifests,objects}
 })
 assert.equal(result.files.manifests.length,3);assert.equal(result.files.objects.length,3);assert.ok(result.files.manifests.every(f=>f.encrypted&&f.size>0));assert.ok(result.files.objects.every(f=>f.count>=6&&f.total>0))
 result.groups.push('choose once then three Both saves, including reload, without another picker; actual encrypted file/manifest close and six client-decrypted outputs')
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[])
}finally{await writeFile(evidenceURL('folder.json'),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify(result))
