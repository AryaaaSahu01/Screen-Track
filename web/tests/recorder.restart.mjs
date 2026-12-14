import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {openLatest} from './support/ui-navigation.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const profile=fileURLToPath(evidenceURL('profiles/restart-'+crypto.randomUUID()))
await mkdir(profile,{recursive:true})
const result={controlledIdentity:true,controlledSource:true,realBrowserRestart:true,groups:[],errors:[],lifecycle:[],network:[],consoleErrors:[]}
const user={id:'11111111-1111-4111-8111-111111111111',email:'restart@example.test',display_name:'Restart fixture',elevated:false}
const workspace={id:'22222222-2222-4222-8222-222222222222',owner_id:user.id,kind:'personal',name:'Persistent personal fixture',role:'owner',time_zone:'UTC',created_at:new Date().toISOString()}
async function launch(){
 const context=await ownBrowser(chromium.launchPersistentContext(profile,{executablePath:browserExecutable,headless:true,viewport:null}))
 await context.route('**/api/v1/**',r=>{const path=new URL(r.request().url()).pathname;return r.fulfill({json:path==='/api/v1/recordings/summary'?{visible_business_sessions:0}:path==='/api/v1/me'?user:path==='/api/v1/me/signing-keys'?{items:[]}:path==='/api/v1/workspaces'?{items:[workspace]}:workspace})})
 await installControlledFolder(context);await context.addInitScript(()=>{window.__screenGrants=0;Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{window.__screenGrants++;const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);return c.captureStream(5)}})})
 context.on('close',()=>result.lifecycle.push('owned persistent context closed'))
 const page=await context.newPage();page.on('crash',()=>result.lifecycle.push('page crashed'));page.on('response',r=>result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()}));page.on('console',m=>{if(m.type()==='error')result.consoleErrors.push(m.text().replace(/https?:\/\/\S+/g,'[URL redacted]'))});page.setDefaultTimeout(20000);page.on('pageerror',e=>result.errors.push(e.message));page.on('dialog',d=>d.accept())
 await page.goto(origin);await page.getByRole('heading',{name:'Start a session'}).waitFor()
 return {context,page}
}
let current
try{
 current=await launch()
 await prepareRecordingFolder(current.page);await current.page.getByRole('button',{name:'Start recording',exact:true}).click()
 await current.page.getByRole('button',{name:'Pause',exact:true}).waitFor();await current.page.waitForTimeout(2200)
 result.before=await current.page.getByLabel('Current recording').innerText()
 await current.context.close();current=null
 await new Promise(resolve=>setTimeout(resolve,1500))
 current=await launch()
 await openLatest(current.page)
 await current.page.getByRole('button',{name:'Resume with new screen permission',exact:true}).waitFor()
 result.reopened=await current.page.locator('.recording-detail').innerText()
 assert.match(result.reopened,/did not continue while closed/)
 assert.equal(await current.page.evaluate(()=>window.__screenGrants),0)
 await current.page.getByRole('button',{name:'Resume with new screen permission',exact:true}).click()
 await current.page.getByRole('button',{name:'Pause',exact:true}).waitFor();await current.page.waitForTimeout(1200)
 assert.equal(await current.page.evaluate(()=>window.__screenGrants),1)
 await current.page.getByRole('button',{name:'Stop',exact:true}).click()
 await current.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:120000})
 result.output=await current.page.locator('.recording-output > p').innerText()
 await current.page.getByRole('button',{name:'Play local Fast',exact:true}).click()
 const video=current.page.getByLabel('Locally decrypted timelapse');await video.waitFor()
 result.playback=await verifyPlayback(video)
 result.keyPersistence=await current.page.evaluate(async()=>{
  const db=await new Promise(resolve=>{const q=indexedDB.open('screen-track-recorder-v1');q.onsuccess=()=>resolve(q.result)})
  const keys=await new Promise(resolve=>{const q=db.transaction('keys').objectStore('keys').get('11111111-1111-4111-8111-111111111111');q.onsuccess=()=>resolve(q.result)})
  return {signingNonextractable:keys.privateKey.extractable===false,wrappingNonextractable:keys.wrapping.extractable===false}
 })
 assert.deepEqual(result.keyPersistence,{signingNonextractable:true,wrappingNonextractable:true})
 result.groups.push('closed Chromium process reopens the same isolated profile, authenticates encrypted journal with persisted CryptoKeys, requires new source permission, resumes without closed time and plays decrypted final')
 assert.deepEqual(result.errors,[]);result.completed=true
}finally{await current?.context.close();await writeFile(evidenceURL('persistent-recovery.json'),JSON.stringify(result,null,2))}
console.log(JSON.stringify(result))
