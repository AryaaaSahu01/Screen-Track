import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {origin,browserExecutable,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import {chooseWorkspace} from './support/ui-navigation.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'})),context=await browser.newContext({viewport:null}),page=await context.newPage()
page.setDefaultTimeout(20000)
const result={realAPI:true,realPostgreSQL:true,controlledSignedIssuer:true,realProvider:false,browser:browser.version(),groups:[],network:[],errors:[],expectedHTTP:[],completed:false}
page.on('pageerror',e=>result.errors.push(e.message));page.on('console',m=>{if(m.type()==='error'){if(/^Failed to load resource:.*404/.test(m.text()))result.expectedHTTP.push(m.text());else result.errors.push(m.text())}})
page.on('response',r=>result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()}))
async function request(method,path,body){return page.evaluate(async({method,path,body})=>{const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});return {status:r.status,value:r.status===204?null:await r.json()}},{method,path,body})}
const nav=async name=>{await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name,exact:true}).click();await page.getByRole('heading',{name,exact:true}).waitFor()}
const total=async n=>{await page.getByLabel('Recording totals',{exact:true}).getByText('Business recordings visible to you:',{exact:false}).filter({hasText:String(n)}).waitFor()}
try{
 await page.goto(origin+'/__fixture/session').catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e});await page.goto(origin)
 await chooseWorkspace(page,'Real API browser fixture');await total(0)
 const workspaces=await request('GET','/api/v1/workspaces'),w=workspaces.value.items.find(w=>w.kind==='business'),base='/api/v1/workspaces/'+w.id
 assert.equal(workspaces.status,200);const summary=await request('GET','/api/v1/recordings/summary');assert.deepEqual(summary,{status:200,value:{visible_business_sessions:0}})
 const directory=await request('GET',base+'/members');assert.equal(directory.status,200);assert.equal(directory.value.items.length,1);assert.equal(directory.value.items[0].role,'owner');assert.equal(typeof directory.value.items[0].active,'boolean')
 result.groups.push('actual authenticated Go/PostgreSQL summary and directory response contracts')
 await nav('Settings');await page.getByLabel('Workspace name',{exact:true}).fill('Canonical integration fixture');await page.getByLabel('Workspace time zone',{exact:true}).fill('Asia/Kolkata')
 const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===base)
 await page.getByRole('button',{name:'Save workspace settings',exact:true}).click();const response=await saved;assert.equal(response.status(),200)
 const canonical=await request('GET',base);assert.equal(canonical.value.name,'Canonical integration fixture');assert.equal(canonical.value.time_zone,'Asia/Kolkata')
 await page.reload();await page.getByLabel('Workspace name',{exact:true}).waitFor();assert.equal(await page.getByLabel('Workspace name',{exact:true}).inputValue(),'Canonical integration fixture')
 result.groups.push('real settings PUT, authoritative refresh and reload retain canonical workspace')
 await nav('People');await page.getByRole('heading',{name:'Members',exact:true}).waitFor()
 await page.getByLabel('Invitation email',{exact:true}).fill('integration-'+crypto.randomUUID()+'@example.test')
 const invitation=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===base+'/invitations')
 await page.getByRole('button',{name:'Create invitation',exact:true}).click();const created=await invitation;assert.equal(created.status(),201)
 const dto=await created.json();assert.equal(dto.role,'member');assert.equal(dto.accepted_at,null);assert.equal(dto.revoked_at,null);assert.equal('token' in dto,false);assert.ok(Date.parse(dto.expires_at)>Date.parse(dto.created_at))
 await page.getByRole('button',{name:'Copy invitation code',exact:true}).waitFor();await page.getByRole('button',{name:'Cancel invitation intent',exact:true}).click()
 await page.getByRole('button',{name:'Revoke',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click();await page.getByText('Revoked',{exact:true}).waitFor()
 const invitations=await request('GET',base+'/invitations');assert.equal(invitations.status,200);assert.ok(invitations.value.items.find(i=>i.id===dto.id).revoked_at)
 result.groups.push('real fresh-elevated invitation201 DTO, no raw-token receipt/email claim, explicit revoke204 and canonical refresh')
 const recording=crypto.randomUUID(),capture=crypto.randomUUID(),record=base+'/recordings/'+recording
 assert.equal((await request('PUT',record+'/capture',{capture_id:capture,mode:'both',max_active_ms:1000})).status,201)
 assert.equal((await request('PUT',record+'/finish',{capture_id:capture,status:'local_finalized',active_ms:500})).status,200)
 await nav('Overview');await page.getByRole('button',{name:'Refresh totals',exact:true}).click();await total(1)
 assert.deepEqual((await request('GET','/api/v1/recordings/summary')).value,{visible_business_sessions:1})
 const detail=await request('GET',record);assert.equal(detail.value.cloud_available,false);assert.equal(detail.value.cloud_playable,false)
 result.groups.push('real admitted Both finalized session counts once before media upload, independently of date/page/readiness')
 await page.goto(origin+'/__fixture/session').catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e});await page.goto(origin);await chooseWorkspace(page,'Real API browser fixture');await total(0)
 assert.deepEqual((await request('GET','/api/v1/recordings/summary')).value,{visible_business_sessions:0})
 result.groups.push('actual second authenticated account restores isolated summary and canonical workspace')
 assert.deepEqual(result.errors,[]);result.completed=true
}finally{await context.close();await browser.close();await writeFile(evidenceURL('integration.json'),JSON.stringify(result,null,2))}
console.log(JSON.stringify({groups:result.groups,errors:result.errors,completed:result.completed}))
