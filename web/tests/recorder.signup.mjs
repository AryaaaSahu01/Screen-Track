import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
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
 const state={user:null,options:{email_signup_enabled:false,google_signup_enabled:false},optionsStatus:200,optionsHTML:false,optionsGate:null,registrationStatus:200,registrationBody:{authorization_url:provider},registrationGate:null,posts:[],optionsCalls:0,providerDocuments:0,loginDocuments:0,...config}
 await installControlledFolder(context)
await context.route('**/*',async route=>{
  const request=route.request(),u=new URL(request.url()),path=u.pathname
  if(u.origin===new URL(provider).origin){state.providerDocuments+=request.isNavigationRequest()?1:0;return route.fulfill({contentType:'text/html',body:'<!doctype html><h1>Controlled provider navigation</h1>'})}
  if(u.origin!==origin){result.external.push(u.origin);return route.abort()}
  const json=(body,status=200,headers={})=>route.fulfill({status,json:body,headers:{'Cache-Control':'no-store',...headers}})
  if(path==='/api/v1/me'){if(state.sessionGate)await state.sessionGate.promise;return state.sessionStatus===503?json({code:'unavailable',message:'Service unavailable'},503):state.user?json(state.user):json({code:'unauthenticated',message:'Sign in to continue.'},401)}
  if(path==='/api/v1/auth/options'){
   state.optionsCalls++
   if(state.optionsGate)await state.optionsGate.promise
   return state.optionsHTML?route.fulfill({contentType:'text/html',body:'<h1>Unexpected proxy</h1>'}):json(state.options,state.optionsStatus)
  }
  if(path==='/api/v1/auth/register'||path==='/api/v1/auth/google'){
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
try{
 let f=await fixture()
 try{
  await f.page.goto(origin);await f.page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
  assert.equal(await f.page.locator('.app-header').count(),0)
  assert.equal(await f.page.getByLabel('Account appearance',{exact:true}).count(),0)
  await f.page.getByRole('link',{name:'Create account',exact:true}).click()
  await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  assert.equal(new URL(f.page.url()).pathname,'/signup')
  await f.page.goBack();await f.page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
  await f.page.goForward();await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  await f.page.reload();await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  await f.page.getByRole('link',{name:'Back to sign in',exact:true}).click();await f.page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
  result.groups.push('direct signup, reload, same-document Create account, Back/Forward and safe Back to sign in')
 }finally{await f.close()}

 for(const config of [{},{optionsStatus:404}]){
  f=await fixture(config)
  try{
   await signup(f)
   await f.page.locator('#registration-preview').waitFor()
   const inputs=f.page.locator('#registration-preview input')
   assert.equal(await inputs.count(),6)
   assert.equal(await inputs.evaluateAll(nodes=>nodes.every(n=>n.disabled&&!n.name&&!n.value)),true)
   assert.equal(await f.page.getByRole('button',{name:'Sign Up',exact:true}).isDisabled(),true)
   assert.equal(await f.page.getByRole('status').count(),1)
   assert.equal(await f.page.getByRole('button',{name:'Continue with email',exact:true}).count(),0)
   assert.equal(await f.page.getByLabel('Account appearance',{exact:true}).count(),0)
   assert.equal(await f.page.locator('#registration-preview').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))),false)
   assert.equal(f.state.posts.length,0);assert.ok(f.state.optionsCalls>=1)
   await f.page.getByRole('link',{name:'Sign in',exact:true}).click()
   await f.page.getByRole('heading',{name:'Controlled sign in navigation',exact:true}).waitFor()
   assert.equal(f.state.loginDocuments,1)
   result.groups.push('inert provider-theme registration preview cannot collect/submit; existing sign in is full-document')
  }finally{await f.close()}
 }

 for(const config of [{options:enabled},{options:{email_signup_enabled:false,google_signup_enabled:true}}]){
  f=await fixture(config)
  try{await signup(f)
   if(config.options.google_signup_enabled)await f.page.getByRole('button',{name:'Continue with Google',exact:true}).click()
   await f.page.getByRole('heading',{name:'Controlled provider navigation',exact:true}).waitFor()
   assert.equal(f.state.providerDocuments,1);assert.equal(f.state.posts.length,1)
   assert.deepEqual(f.state.posts[0].body,{})
   result.groups.push('capability-driven email/Google uses one full-document provider navigation without app credentials')
  }finally{await f.close()}
 }
 for(const config of [{optionsStatus:503},{optionsHTML:true}]){
  f=await fixture(config);try{await signup(f);await f.page.getByRole('alert').waitFor();assert.equal(await f.page.locator('input[type=password]').count(),0);assert.equal(f.state.posts.length,0);result.groups.push('service/malformed options remain actionable errors, not false disabled capability')}finally{await f.close()}
 }
 const gate=deferred();f=await fixture({sessionGate:gate})
 try{
  await f.page.goto(origin+'/signup');await f.page.getByText('Checking your session…',{exact:true}).waitFor()
  assert.equal(await f.page.locator('.auth-layout').count(),1)
  gate.resolve();await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  f.state.user=actor;await f.page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await f.page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
  assert.equal(new URL(f.page.url()).pathname,'/');assert.equal(f.state.posts.length,0)
  result.groups.push('shared checking shell; restored session leaves preview without changing actor')
 }finally{gate.resolve();await f.close()}

 f=await fixture({sessionStatus:503})
 try{
  await f.page.goto(origin+'/signup');await f.page.getByRole('heading',{name:'We couldn’t check your session',exact:true}).waitFor()
  assert.equal(await f.page.locator('.auth-layout').count(),1)
  f.state.sessionStatus=200;await f.page.getByRole('button',{name:'Check session again',exact:true}).click()
  await f.page.getByRole('heading',{name:'Create your account',exact:true}).waitFor()
  result.groups.push('recoverable service error uses the same shell and deliberate safe retry')
 }finally{await f.close()}

 f=await fixture({user:actor})
 try{
  await f.page.goto(origin+'/signup')
  await f.page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
  assert.equal(f.state.optionsCalls,0);assert.equal(new URL(f.page.url()).pathname,'/')
  await f.context.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{const c=document.createElement('canvas');c.width=640;c.height=360;c.getContext('2d').fillRect(0,0,640,360);return c.captureStream(5)}})})
  await f.page.reload();await prepareRecordingFolder(f.page);await f.page.getByRole('button',{name:'Start recording',exact:true}).click()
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
