import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'})),context=await browser.newContext({viewport:null}),page=await context.newPage()
page.setDefaultTimeout(15000)
const result={controlledIdentity:true,realProvider:false,browser:browser.version(),origin,groups:[],errors:[],expectedHTTP:[],network:[],completed:false}
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),at='2026-12-01T00:00:00Z'
let actor=1,available=true,summaryFail=false,role='owner',detailDenied=false,artifactMissing=false
const user=()=>({id:id(actor),email:'lifecycle'+actor+'@example.test',display_name:'Lifecycle '+actor,elevated:true})
const business=()=>({...personal(),id:id(30),kind:'business',name:'Business lifecycle',role})
const recording={id:id(31),workspace_id:id(30),account_id:id(90),mode:'fast',status:'local_finalized',active_ms:1000,started_at:at,closed_at:at,cloud_available:true,cloud_playable:true,media_protection:'legacy_plaintext'}
const personal=()=>({id:id(actor+10),kind:'personal',name:'Personal lifecycle',owner_id:id(actor),role:'owner',time_zone:'UTC',created_at:at})
page.on('console',m=>{if(m.type()==='error'){if(/^Failed to load resource:.*(403|404|503)/.test(m.text()))result.expectedHTTP.push(m.text());else result.errors.push(m.text())}})
page.on('pageerror',e=>result.errors.push(e.message));page.on('response',r=>result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()}))
await context.addInitScript(()=>{
 window.__popListeners=new Set();window.__themeListeners=new Set()
 const add=window.addEventListener.bind(window),remove=window.removeEventListener.bind(window)
 window.addEventListener=(name,fn,...args)=>{if(name==='popstate')window.__popListeners.add(fn);return add(name,fn,...args)}
 window.removeEventListener=(name,fn,...args)=>{if(name==='popstate')window.__popListeners.delete(fn);return remove(name,fn,...args)}
 const match=window.matchMedia.bind(window)
 window.matchMedia=query=>{const m=match(query),a=m.addEventListener.bind(m),r=m.removeEventListener.bind(m);if(query==='(prefers-color-scheme: dark)'){m.addEventListener=(name,fn,...args)=>{if(name==='change')window.__themeListeners.add(fn);return a(name,fn,...args)};m.removeEventListener=(name,fn,...args)=>{if(name==='change')window.__themeListeners.delete(fn);return r(name,fn,...args)}}return m}
})
await context.route('**/api/**',route=>{
 const path=new URL(route.request().url()).pathname
 const send=(json,status=200)=>route.fulfill({json,status})
 if(path==='/api/v1/me')return available?send(user()):send({code:'unavailable',message:'Controlled service interruption'},503)
 if(path==='/api/v1/me/signing-keys')return send({items:[]})
 if(path==='/api/v1/recordings/summary')return summaryFail?send({code:'unavailable',message:'Controlled summary failure'},503):send({visible_business_sessions:actor===1?7:2})
 if(path==='/api/v1/workspaces')return send({items:[personal(),business()]})
 if(path==='/api/v1/workspaces/'+id(30))return send(business())
 if(path.endsWith('/calendar'))return send({month:new URL(route.request().url()).searchParams.get('month'),time_zone:'UTC',days:[]})
 if(path.endsWith('/recordings'))return send({items:role==='owner'?[recording]:[]})
 if(path.endsWith('/recordings/'+id(31)))return detailDenied?send({code:'forbidden',message:'Controlled fresh recording denial'},403):send(recording)
 if(path.endsWith('/media/fast'))return artifactMissing?send({code:'not_found',message:'Controlled missing artifact'},404):route.fulfill({status:200,contentType:'video/mp4'})
 if(path==='/api/v1/workspaces/'+personal().id)return send(personal())
 return send({code:'not_found',message:'Controlled missing'},404)
})
const nav=async name=>{await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name,exact:true}).click();await page.getByRole('heading',{name,exact:true}).waitFor()}
try{
 await page.goto(origin);await page.getByRole('heading',{name:'Overview',exact:true}).waitFor()
 result.vite=result.network.some(n=>n.path==='/@vite/client');if(process.env.RECORDER_APP_MODE==='dev')assert.equal(result.vite,true,'Use actual Vite, not dist as StrictMode evidence')
 await page.waitForFunction(()=>window.__popListeners.size===1&&window.__themeListeners.size===1)
 result.listeners=await page.evaluate(()=>({pop:window.__popListeners.size,theme:window.__themeListeners.size}))
 await nav('People');await nav('Settings');await page.goBack();await page.getByRole('heading',{name:'People',exact:true}).waitFor();await page.goForward();await page.getByRole('heading',{name:'Settings',exact:true}).waitFor()
 result.groups.push('constructor/effect replay leaves one listener; real browser Back/Forward works')
 await page.locator('#theme-select').selectOption('system')
 await page.emulateMedia({colorScheme:'dark'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
 await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light')
 await page.reload();await page.getByRole('heading',{name:'Settings',exact:true}).waitFor();await page.waitForFunction(()=>window.__popListeners.size===1&&window.__themeListeners.size===1)
 result.groups.push('system media changes and full page remount restore active subscriptions')
 await nav('Overview');await page.getByLabel('Recording totals',{exact:true}).getByText('Business recordings visible to you:',{exact:false}).filter({hasText:'7'}).waitFor()
 summaryFail=true;await page.getByRole('button',{name:'Refresh totals',exact:true}).click();await page.getByRole('alert').filter({hasText:'temporarily unavailable'}).waitFor()
 assert.match(await page.getByLabel('Recording totals',{exact:true}).innerText(),/Business recordings visible to you: Unavailable/)
 summaryFail=false;await page.getByRole('button',{name:'Try again',exact:true}).click();await page.getByLabel('Recording totals',{exact:true}).getByText('Business recordings visible to you:',{exact:false}).filter({hasText:'7'}).waitFor()
 result.groups.push('summary failure remains unavailable with explicit retry, never failure zero')
 await page.getByLabel('Workspace',{exact:true}).selectOption(id(30));await nav('Recordings')
 await page.locator('.recordings-table').getByRole('link',{name:/Recording ·/}).first().click()
 await page.getByRole('button',{name:'Play private server video',exact:true}).waitFor()
 role='member';detailDenied=true;await page.getByRole('button',{name:'Refresh workspaces',exact:true}).click()
 await page.getByRole('alert').filter({hasText:'Controlled fresh recording denial'}).waitFor()
 assert.equal(await page.getByRole('heading',{name:'Server copies',exact:true}).count(),0)
 assert.equal(await page.getByRole('button',{name:'Play private server video',exact:true}).count(),0)
 role='owner';detailDenied=false;artifactMissing=true;await page.getByRole('button',{name:'Refresh workspaces',exact:true}).click()
 await page.getByText('No server artifact is currently available.',{exact:false}).waitFor()
 await page.getByRole('heading',{name:/Recording ·/,exact:false}).waitFor()
 result.groups.push('role downgrade/fresh detail denial clears cached server actions; individual artifact404 retains recording authority')
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Overview',exact:true}).click()

 available=false;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByRole('heading',{name:'We couldn’t check your session',exact:true}).waitFor()
 available=true;actor=2;await page.getByRole('button',{name:'Check session again',exact:true}).click();await page.getByRole('banner').getByText('Lifecycle 2',{exact:true}).waitFor()
 await page.getByLabel('Recording totals',{exact:true}).getByText('Business recordings visible to you:',{exact:false}).filter({hasText:'2'}).waitFor()
 assert.equal(await page.getByRole('banner').getByText('Lifecycle 1',{exact:true}).count(),0)
 result.groups.push('service failure and account restoration retain live controller subscriptions and fence totals')
 assert.deepEqual(result.errors,[]);result.completed=true
}finally{await context.close();await browser.close();await writeFile(evidenceURL('lifecycle.json'),JSON.stringify(result,null,2))}
console.log(JSON.stringify(result))
