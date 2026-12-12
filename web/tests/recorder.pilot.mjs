// Actual Keycloak/API, isolated persistent test profile, controlled source only.
// This does not satisfy native folder/screen-picker or successful MFA gates.
import {browserExecutable,evidenceURL,origin,ownBrowser} from './support/browser-configuration.mjs'
import {openLatest} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {createRequire} from 'node:module'
import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const credentials=Object.fromEntries((await readFile(new URL('../../server/.env.pilot',import.meta.url),'utf8')).trim().split(/\r?\n/).map(line=>{const i=line.indexOf('=');return [line.slice(0,i),line.slice(i+1)]}))
const seconds=Number(process.env.PILOT_SAMPLE_SECONDS??180);assert.ok(seconds>=30&&seconds<=300)
const profile=fileURLToPath(evidenceURL('member-profile'))
const result={actualKeycloak:true,actualGoPostgreSQLRiver:true,controlledSource:true,nativePermissions:false,status:'RUNNING',requestedSeconds:seconds,errors:[],network:[],metrics:{},groups:[]}
let context,page
async function open(){
 context=await ownBrowser(chromium.launchPersistentContext(profile,{executablePath:browserExecutable,headless:true,viewport:{width:1440,height:900}}));page=context.pages()[0];page.setDefaultTimeout(30000)
 page.on('pageerror',e=>result.errors.push(e.message.replace(/https?:\/\/\S+/g,'[URL redacted]')))
 page.on('response',r=>{const u=new URL(r.url());if(u.origin===origin)result.network.push({method:r.request().method(),path:u.pathname,status:r.status()})})
 await context.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;canvas.getContext('2d').fillRect(0,0,640,360);return canvas.captureStream(5)}})})
}
async function vault(){return page.evaluate(()=>new Promise((resolve,reject)=>{const request=indexedDB.open('screen-track-recorder-v1');request.onerror=()=>reject(Error('Vault unavailable'));request.onsuccess=()=>{const db=request.result,tx=db.transaction(['files','keys']),files=tx.objectStore('files').getAll(),keys=tx.objectStore('keys').getAll();tx.oncomplete=async()=>{let encrypted=0,bytes=0;for(const blob of files.result){bytes+=blob.size;if(new TextDecoder().decode(await blob.slice(0,4).arrayBuffer())==='STE1')encrypted++}const stored=keys.result.flatMap(row=>Object.values(row)).filter(value=>value instanceof CryptoKey);resolve({objects:files.result.length,encryptedObjects:encrypted,bytes,nonextractableKeys:stored.filter(k=>!k.extractable).length});db.close()};tx.onabort=()=>reject(Error('Vault transaction failed'))}}))}
try{
 await open();await page.goto(origin)
 await page.waitForFunction(()=>document.querySelector('#workspace-select')||Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Sign in'))
 if(await page.getByRole('button',{name:'Sign in',exact:true}).count()){
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  assert.equal(new URL(page.url()).origin,'http://localhost:8280')
  await page.locator('#username').fill('member');await page.locator('#password').fill(credentials.PILOT_MEMBER_LOGIN_PASSWORD);delete credentials.PILOT_MEMBER_LOGIN_PASSWORD
  await page.locator('#kc-login').click()
  if(await page.locator('#otp').count()){result.status='BLOCKED';throw Error('Human challenge required')}
  await page.waitForURL(u=>u.origin===origin&&u.pathname==='/',{timeout:30000})
 }
 const actor=await page.evaluate(async()=>(await fetch('/api/v1/me')).json());assert.equal(actor.email,'member@example.test');result.auth={session:true,elevated:actor.elevated===true}
 await page.getByRole('heading',{name:'Overview',exact:true}).waitFor()
 const workspaces=await page.evaluate(async()=>(await fetch('/api/v1/workspaces')).json());assert.equal(workspaces.items.filter(w=>w.kind==='personal').length,1)
 const rejectedOrigin=await context.request.post(origin+'/api/v1/auth/logout',{headers:{Origin:'http://localhost:9'},timeout:10000})
 assert.equal(rejectedOrigin.status(),403);result.network.push({method:'POST',path:'/api/v1/auth/logout',status:403,controlledWrongOrigin:true})
 assert.equal(await page.evaluate(async()=>(await fetch('/api/v1/me')).status),200)
 result.groups.push('actual real Keycloak password/callback/HttpOnly-backed session and exactly one personal workspace; wrong-Origin mutation403 preserves session; no fixture login')
 await page.getByLabel('Mode',{exact:true}).selectOption('both');await page.getByRole('button',{name:'Start recording',exact:true}).click();await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 const start=Date.now();let maximumHeap=0
 await page.waitForTimeout(12000);await page.getByRole('button',{name:'Pause',exact:true}).click();await page.getByRole('button',{name:'Resume',exact:true}).waitFor()
 const paused=await page.getByRole('region',{name:'Current recording'}).innerText();await page.waitForTimeout(3000);const stillPaused=await page.getByRole('region',{name:'Current recording'}).innerText()
 const active=text=>Number(text.match(/([0-9.]+) active seconds/)[1]);assert.equal(active(paused),active(stillPaused));result.metrics.pauseExcluded=true
 await page.getByRole('button',{name:'Resume',exact:true}).click()
 const background=await context.newPage();await background.goto('about:blank');result.metrics.backgroundTab=true
 while(Date.now()-start<(seconds+3)*1000){maximumHeap=Math.max(maximumHeap,await page.evaluate(()=>performance.memory?.usedJSHeapSize??0));await page.waitForTimeout(5000)}
 await background.close();await page.bringToFront();result.metrics.wallMS=Date.now()-start;result.metrics.banner=await page.getByRole('region',{name:'Current recording'}).innerText();result.metrics.maximumObservedJSHeapBytes=maximumHeap
 await page.getByRole('button',{name:'Stop',exact:true}).click();await openLatest(page)
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:120000});await page.getByRole('button',{name:'Play local Screenshots',exact:true}).waitFor()
 result.metrics.outputs=await page.locator('.recording-output').allTextContents();result.metrics.vault=await vault();assert.ok(result.metrics.vault.encryptedObjects>2&&result.metrics.vault.nonextractableKeys>=2)
 result.metrics.playback={}
 for(const kind of ['Fast','Screenshots']){await page.getByRole('button',{name:'Play local '+kind,exact:true}).click();result.metrics.playback[kind]=await verifyPlayback(page.getByLabel('Locally decrypted timelapse'));await page.getByRole('button',{name:'Close playback',exact:true}).click()}
 assert.equal(result.network.some(r=>/uploads/.test(r.path)),false)
 const recordPage=page.url();await context.close();await open();await page.goto(recordPage)
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor();await page.getByRole('button',{name:'Play local Fast',exact:true}).click();result.metrics.reopened=await verifyPlayback(page.getByLabel('Locally decrypted timelapse'))
 result.groups.push('wall-time Both/background/pause, actual WASM/encrypted profile vault, local output playback and reopened same-profile key playback; personal never uploaded')
 const logoutResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/auth/logout'&&r.request().method()==='POST')
 await page.getByRole('button',{name:'Sign out',exact:true}).click();assert.equal((await logoutResponse).status(),204);const status=await page.evaluate(async()=>(await fetch('/api/v1/me')).status);assert.equal(status,401);result.groups.push('actual backend logout then unauthenticated401')
 assert.deepEqual(result.errors,[]);result.status='PASS'
}catch(error){result.status=result.status==='BLOCKED'?'BLOCKED':'FAIL';result.failureClass=error.name;result.failureSummary=String(error.message).split('\n')[0].replace(/https?:\/\/\S+/g,'[URL redacted]');throw Error('Real-provider pilot check did not pass; inspect sanitized result. No credentials or provider URLs are exported.')}
finally{await writeFile(evidenceURL('real-provider-pilot.json'),JSON.stringify(result,null,2));await context?.close()}
console.log(JSON.stringify({status:result.status,groups:result.groups,metrics:result.metrics}))
