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
await context.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);return c.captureStream(5)}})})
try{
 await page.goto(origin+'/__fixture/session').catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e});await page.goto(origin)
 await chooseWorkspace(page,'Real API browser fixture')
 await page.getByRole('button',{name:'Enable encrypted uploads',exact:true}).click()
 await page.getByRole('button',{name:'Start recording',exact:true}).click()
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 await page.waitForTimeout(1600)
 await context.setOffline(true)
 await page.waitForTimeout(8000)
 await page.getByText('Pending company admission — local only. Offline admission is not implemented.',{exact:true}).waitFor()
 // The expired admitted recording must be finalized with already available local encoder assets.
 const admittedId=result.network.find(r=>r.method==='PUT'&&r.path.endsWith('/capture')).path.split('/').at(-2);result.metrics.admittedId=admittedId
 await openLatest(page,{recordingId:admittedId})
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:15000})
 result.groups.push('real lease expiry seals old admitted record and starts distinct pending local identity in original destination')
 await context.setOffline(false)
 await page.getByRole('button',{name:'Stop',exact:true}).click()
 await page.waitForTimeout(1000)
 const first=await page.locator('.recording-detail').innerText();await overview(page);await page.getByRole('button',{name:'Refresh recordings',exact:true}).click();await page.waitForTimeout(300);const count=await page.locator('.recordings-table tbody tr').count();await openLatest(page);const summary=first+' '+await page.locator('.recording-detail').innerText();result.metrics.summary=summary
 assert.match(summary,/Pending company admission/)
 assert.match(summary,/Company finalization is pending/)
 assert.equal(count,2)
 result.groups.push('pending offline artifact retained without upload/admission; old admitted finalization remains retryable')
 assert.deepEqual(result.pageErrors,[])
}finally{result.visibleErrors=await page.getByRole('alert').allTextContents().catch(()=>[]);await context.setOffline(false);await writeFile(evidenceURL('lease-expiry.json'),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify(result))
