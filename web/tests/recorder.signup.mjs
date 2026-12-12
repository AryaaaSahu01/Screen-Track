import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import {openLatest} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
import {signupVisual} from './support/signup-visual.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:true}))
const result={controlledAPI:true,controlledRecorderSource:true,nativePermissionProof:false,groups:[],pageErrors:[],unexpectedConsole:[],expectedHTTP:[],external:[],completed:false}
const actor={id:'11111111-1111-4111-8111-111111111111',email:'signup-ui@example.test',display_name:'Signup UI fixture',elevated:false}
const workspace={id:'22222222-2222-4222-8222-222222222222',name:'Personal fixture',kind:'personal',role:'owner',owner_id:actor.id,time_zone:'UTC',created_at:'2026-12-12T00:00:00Z'}
const enabled={email_signup_enabled:true,google_signup_enabled:false}
const provider='https://signup-provider.fixture.test/start'
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const contexts=new Set()
async function fixture(config={}){
 const context=await browser.newContext({viewport:{width:1366,height:768}})
 contexts.add(context)
 const state={user:null,options:enabled,optionsStatus:200,optionsHTML:false,optionsGate:null,registrationStatus:200,registrationBody:{authorization_url:provider},registrationGate:null,posts:[],optionsCalls:0,providerDocuments:0,loginDocuments:0,...config}
 await context.route('**/*',async route=>{
  const request=route.request(),u=new URL(request.url()),path=u.pathname
  if(u.origin===new URL(provider).origin){state.providerDocuments+=request.isNavigationRequest()?1:0;return route.fulfill({contentType:'text/html',body:'<!doctype html><h1>Controlled provider navigation</h1>'})}
  if(u.origin!==origin){result.external.push(u.origin);return route.abort()}
  const json=(body,status=200,headers={})=>route.fulfill({status,json:body,headers:{'Cache-Control':'no-store',...headers}})
  if(path==='/api/v1/me')return state.user?json(state.user):json({code:'unauthenticated',message:'Sign in to continue.'},401)
  if(path==='/api/v1/auth/options'){
   state.optionsCalls++
   if(state.optionsGate)await state.optionsGate.promise
   return state.optionsHTML?route.fulfill({contentType:'text/html',body:'<h1>Unexpected proxy</h1>'}):json(state.options,state.optionsStatus)
  }
  if(path==='/api/v1/auth/register'){
   state.posts.push({method:request.method(),body:request.postDataJSON()})
   const gate=state.registrationGate;if(gate)await gate.promise
   return json(state.registrationBody,state.registrationStatus,state.registrationStatus===429?{'Retry-After':'1'}:{})
  }
  if(path==='/api/v1/auth/login'){state.loginDocuments+=request.isNavigationRequest()?1:0;return route.fulfill({contentType:'text/html',body:'<!doctype html><h1>Controlled sign in navigation</h1>'})}
  if(path==='/api/v1/me/signing-keys')return json({items:[]})
  if(path==='/api/v1/workspaces')return json({items:[workspace]})
  if(path==='/api/v1/workspaces/'+workspace.id)return json(workspace)
  if(path==='/api/v1/recordings/summary')return json({visible_business_sessions:0})
  if(path.startsWith('/api/'))return json({code:'not_found',message:'Controlled missing API'},404)
  return route.continue()
 })
 const page=await context.newPage();page.setDefaultTimeout(5000)
 page.on('pageerror',e=>result.pageErrors.push(e.message))
 page.on('console',m=>{if(m.type()==='error'){if(/401|404|429|503|ERR_ABORTED/.test(m.text()))result.expectedHTTP.push(m.text().replace(/https?:\/\/\S+/g,'[URL]'));else result.unexpectedConsole.push(m.text())}})
 return {context,page,state,async close(){state.optionsGate?.resolve();state.registrationGate?.resolve();await context.close();contexts.delete(context)}}
}
async function signup(f){await f.page.goto(origin+'/signup');await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()}
const email=page=>page.getByRole('button',{name:'Continue with email',exact:true})
async function ready(f){await signup(f);await email(f.page).waitFor();await f.page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Continue with email')?.disabled)}
try{
 let f=await fixture()
 try{
  await f.page.goto(origin);await f.page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
  assert.equal(await f.page.getByRole('link',{name:'Create account',exact:true}).count(),1,'Signed-out screen must expose Create account')
  await f.page.getByRole('link',{name:'Create account',exact:true}).click()
  await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  assert.equal(new URL(f.page.url()).pathname,'/signup')
  assert.equal(await f.page.getByRole('button',{name:'Continue with Google',exact:true}).isDisabled(),true)
  assert.equal(await f.page.getByText('Google signup is not available yet.',{exact:true}).isVisible(),true)
  assert.equal(await f.page.locator('input').count(),0,'Credentials remain provider-owned')
  await f.page.goBack();await f.page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
  await f.page.goForward();await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  await f.page.reload();await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  result.groups.push('signed-out entry, explicit signup reload and Back/Forward without React credential forms')
 }finally{await f.close()}

 const optionGate=deferred();f=await fixture({optionsGate:optionGate})
 try{await signup(f);assert.equal(await email(f.page).isDisabled(),true);optionGate.resolve();await f.page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Continue with email')?.disabled);result.groups.push('loading availability is authoritative before email can be submitted')}
 finally{await f.close()}

 for(const config of [{options:{...enabled,email_signup_enabled:false}},{options:{email_signup_enabled:'yes',google_signup_enabled:false}},{options:{...enabled,google_signup_enabled:true}},{optionsHTML:true},{optionsStatus:503,options:{code:'signup_unavailable',message:'Controlled unavailable'}}]){
  f=await fixture(config)
  try{
   await signup(f)
   if(config.options?.email_signup_enabled===false)await f.page.getByText('Email signup is not available right now. You can still sign in.',{exact:true}).waitFor()
   else await f.page.getByRole('alert').waitFor()
   assert.equal(await email(f.page).isDisabled(),true);assert.equal(await f.page.getByRole('button',{name:'Continue with Google',exact:true}).isDisabled(),true)
   assert.equal(await f.page.getByRole('link',{name:'Sign in',exact:true}).getAttribute('href'),'/api/v1/auth/login')
   assert.equal(f.state.posts.length,0)
  }finally{await f.close()}
 }
 result.groups.push('disabled/malformed/unavailable options never enable email or Google and keep sign-in available')

 const gate=deferred();f=await fixture({registrationGate:gate})
 try{
  await ready(f);await email(f.page).click()
  await f.page.getByRole('button',{name:'Opening email signup…',exact:true}).waitFor()
  assert.equal(await f.page.getByRole('button',{name:'Opening email signup…',exact:true}).isDisabled(),true)
  await f.page.getByRole('button',{name:'Opening email signup…',exact:true}).dispatchEvent('click')
  assert.equal(f.state.posts.length,1)
  const announcement=f.page.getByRole('status').filter({hasText:'Opening secure account creation…'})
  assert.equal(await announcement.evaluate(e=>e.closest('[aria-busy="true"]')===null),true,'Pending announcement must not be suppressed by a busy ancestor')
  await f.page.getByRole('button',{name:'Cancel',exact:true}).click()
  gate.resolve();await email(f.page).waitFor();assert.equal(f.state.providerDocuments,0)
  f.state.registrationGate=null;await email(f.page).click();await f.page.getByRole('heading',{name:'Controlled provider navigation',exact:true}).waitFor()
  assert.equal(f.state.providerDocuments,1);assert.equal(f.state.posts.length,2)
  assert.deepEqual(f.state.posts.map(x=>x.body),[{},{}]);assert.ok(f.state.posts.every(x=>x.method==='POST'))
  result.groups.push('duplicate email clicks, cancellation and deliberate retry with full-document server-URL navigation')
 }finally{await f.close()}

 f=await fixture({registrationStatus:503,registrationBody:{code:'signup_unavailable',message:'Controlled unavailable'}})
 try{
  await ready(f);await email(f.page).click();await f.page.getByRole('alert').waitFor()
  assert.equal(await email(f.page).isDisabled(),true);assert.equal(f.state.providerDocuments,0)
  await f.page.getByRole('link',{name:'Sign in',exact:true}).click();await f.page.getByRole('heading',{name:'Controlled sign in navigation',exact:true}).waitFor()
  assert.equal(f.state.loginDocuments,1)
  result.groups.push('signup_unavailable has no false account/email success and preserves full-browser sign-in')
 }finally{await f.close()}

 f=await fixture({registrationStatus:429,registrationBody:{code:'rate_limited',message:'Wait before trying again'}})
 try{
  await ready(f);await email(f.page).click();await f.page.getByRole('alert').waitFor();assert.equal(await email(f.page).isDisabled(),true)
  await f.page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Continue with email')?.disabled)
  assert.equal(f.state.posts.length,1,'Retry deadline must not automatically resubmit')
  f.state.registrationStatus=200;f.state.registrationBody={authorization_url:provider};await email(f.page).click()
  await f.page.getByRole('heading',{name:'Controlled provider navigation',exact:true}).waitFor()
  assert.equal(f.state.posts.length,2);result.groups.push('429 Retry-After countdown and explicit retry without automatic registration')
 }finally{await f.close()}

 f=await fixture({registrationBody:{authorization_url:'javascript:alert(1)'}})
 try{
  await ready(f);await email(f.page).click();await f.page.getByRole('alert').waitFor()
  assert.equal(f.state.providerDocuments,0);assert.equal(new URL(f.page.url()).pathname,'/signup')
  result.groups.push('malformed provider response is recoverable and never executed')
 }finally{await f.close()}

 const restoreGate=deferred();f=await fixture({registrationGate:restoreGate})
 try{
  await ready(f);await email(f.page).click();await f.page.getByRole('button',{name:'Cancel',exact:true}).waitFor()
  f.state.user=actor;await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await f.page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
  restoreGate.resolve();assert.equal(f.state.providerDocuments,0)
  assert.equal(new URL(f.page.url()).pathname,'/');assert.equal(await f.page.locator('.account-email').textContent(),actor.email)
  result.groups.push('session restoration cancels/fences signup and returns to the authorized workspace')
 }finally{await f.close()}

 f=await fixture({user:actor})
 try{
  await f.page.goto(origin+'/signup')
  await f.page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
  assert.equal(f.state.optionsCalls,0);assert.equal(new URL(f.page.url()).pathname,'/')
  await f.context.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);return c.captureStream(5)}})})
  await f.page.reload();await f.page.getByRole('button',{name:'Start recording',exact:true}).click()
  await f.page.getByRole('button',{name:'Pause',exact:true}).waitFor();await f.page.waitForTimeout(1200)
  await f.page.evaluate(()=>{history.pushState(null,'','/signup');dispatchEvent(new PopStateEvent('popstate'))})
  await f.page.waitForFunction(()=>location.pathname==='/')
  assert.equal(await f.page.getByRole('button',{name:'Pause',exact:true}).isVisible(),true);assert.equal(f.state.optionsCalls,0)
  assert.equal(await f.page.locator('.account-email').textContent(),actor.email)
  await f.page.getByRole('button',{name:'Stop',exact:true}).click();await openLatest(f.page)
  await f.page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:60000});await f.page.getByRole('button',{name:'Play local Fast',exact:true}).click()
  result.preservedRecorderPlayback=await verifyPlayback(f.page.getByLabel('Locally decrypted timelapse',{exact:true}))
  result.groups.push('signed-in signup canonicalization preserves actor, application-lifetime capture and encrypted final playback')
 }finally{await f.close()}
 assert.deepEqual(result.pageErrors,[]);assert.deepEqual(result.unexpectedConsole,[]);assert.deepEqual(result.external,[])
 await browser.close()
 result.visual=await signupVisual()
 result.completed=true
}finally{
 for(const context of contexts)await context.close()
 await browser.close()
 await writeFile(evidenceURL('signup-ui.json'),JSON.stringify(result,null,2))
}
console.log(JSON.stringify(result))
