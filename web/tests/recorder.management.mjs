import assert from 'node:assert/strict'
import {setNativeWindowBounds} from './support/native-window.mjs'
import {createRequire} from 'node:module'
import {randomBytes} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {chooseWorkspace} from './support/ui-navigation.mjs'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'}))
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),W=id(11),P=id(12),J=id(13),at='2026-12-01T12:00:00Z',expires='2099-12-01T12:00:00Z'
const result={controlledAPI:true,realProvider:false,groups:[],errors:[],expectedHTTP:[],network:[],layouts:[],browser:browser.version()}
async function fixture(role,{blockedStorage=false}={}){
 const context=await browser.newContext({viewport:null}),page=await context.newPage();page.setDefaultTimeout(15000)
 const s={role,account:id(['owner','coordinator','reviewer','member'].indexOf(role)+1),elevated:true,owner:id(1),name:'Management fixture',zone:'UTC',visible:true,joined:false,transfer:null,inviteTokens:[],lostInvite:false,copyDenied:false,joinStatus:0,joinLost:false,mutationStatus:0,directoryReads:0,holdInvite:false,cancelledInvite:false,releaseInvite:null,hold:false,release:null}
 s.members=['owner','coordinator','reviewer','member'].map((role,i)=>({account_id:id(i+1),email:role+'@example.test',display_name:role.charAt(0).toUpperCase()+role.slice(1)+' fixture',role,active:true,joined_at:at}))
 s.invites=[];s.assignments=[]
 const ws=()=>({id:W,kind:'business',name:s.name,role:s.role,owner_id:s.owner,time_zone:s.zone,created_at:at}),personal=()=>({...ws(),id:P,name:'Personal fixture',kind:'personal',role:'owner',owner_id:s.account}),joined=()=>({...ws(),id:J,name:'Joined fixture',role:'member'})
 page.on('pageerror',e=>result.errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error'){if(/^Failed to load resource:|^net::ERR_FAILED/.test(m.text()))result.expectedHTTP.push(m.text());else result.errors.push(m.text())}})
 page.on('response',r=>result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()}))
 if(blockedStorage)await context.addInitScript(()=>{for(const method of ['getItem','setItem','removeItem'])Storage.prototype[method]=()=>{throw new DOMException('Controlled storage denial','SecurityError')}})
 await context.addInitScript(()=>{
  window.__copyDenied=false;window.__copied=null
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{if(window.__copyDenied)throw new DOMException('Controlled denial','NotAllowedError');window.__copied=value}}})
 })
 await context.route('**/api/**',async route=>{
  const q=route.request(),url=new URL(q.url()),path=url.pathname,method=q.method(),data=q.postDataJSON()
  const send=(value,status=200)=>route.fulfill({status,json:value}),none=()=>route.fulfill({status:204}),failure=(status,code='controlled_error')=>send({code,message:status===403&&code==='step_up_required'?'Confirm identity to continue.':'Controlled '+status+' operation rejection.'},status)
  if(path==='/api/v1/recordings/summary')return send({visible_business_sessions:0})
  if(path==='/api/v1/me')return send({id:s.account,email:s.members.find(m=>m.account_id===s.account)?.email??'fixture@example.test',display_name:'Management '+s.role,elevated:s.elevated})
  if(path==='/api/v1/me/signing-keys')return send({items:[]})
  if(path==='/api/v1/auth/step-up')return send({authorization_url:origin+'/controlled-provider'})
  if(path==='/api/v1/workspaces')return send({items:[personal(),...(s.visible?[ws()]:[]),...(s.joined?[joined()]:[])]})
  if(path==='/api/v1/invitations/accept'){
   if(s.joinStatus)return failure(s.joinStatus)
   s.joined=true;if(s.joinLost){s.joinLost=false;return route.abort('failed')}return send(joined())
  }
  if(path==='/api/v1/workspaces/'+P)return send(personal())
  if(path==='/api/v1/workspaces/'+J)return send(joined())
  if(path==='/api/v1/workspaces/'+W){if(method==='PUT'){s.name=data.name;s.zone=data.time_zone;return send(ws())}return send(ws())}
  if(path.endsWith('/recordings'))return send({items:[]})
  if(path.endsWith('/calendar'))return send({month:url.searchParams.get('month'),time_zone:'UTC',days:[]})
  const part=path.slice(('/api/v1/workspaces/'+W).length)
  if(method!=='GET'&&s.mutationStatus)return failure(s.mutationStatus,s.mutationStatus===403?'step_up_required':'controlled_error')
  if(part==='/members'&&method==='GET'){s.directoryReads++;
   if(!['owner','coordinator'].includes(s.role))return failure(403)
   if(s.hold)await new Promise(r=>{s.release=r})
   return send(url.searchParams.has('cursor')?{items:s.members.slice(2)}:{items:s.members.slice(0,2),next_cursor:id(2)})
  }
  if(part==='/invitations'&&method==='GET')return s.role==='owner'?send(s.invites.length>1?(url.searchParams.has('cursor')?{items:s.invites.slice(1)}:{items:s.invites.slice(0,1),next_cursor:s.invites[0].id}):{items:s.invites}):failure(403)
  if(part==='/invitations'&&method==='POST'){
   if(s.holdInvite)await new Promise(resolve=>{s.releaseInvite=resolve})
   s.inviteTokens.push(data.token)
   const invite={id:id(21),email:data.email,role:data.role,created_at:at,expires_at:expires,accepted_at:null,revoked_at:null}
   s.invites=[invite]
   if(s.lostInvite){s.lostInvite=false;return route.abort('failed')}
   return send(invite,201).catch(error=>{if(!s.cancelledInvite)throw error})
  }
  if(part.startsWith('/invitations/')&&method==='DELETE'){s.invites=s.invites.map(i=>({...i,revoked_at:at}));return none()}
  if(part.startsWith('/members/')&&method==='PUT'){s.members=s.members.map(m=>m.account_id===part.split('/')[2]?{...m,role:data.role}:m);return none()}
  if(part.startsWith('/members/')&&method==='DELETE'){s.members=s.members.map(m=>m.account_id===part.split('/')[2]?{...m,active:false}:m);return none()}
  if(part==='/reviewer-assignments')return send(s.assignments.length>1?(url.searchParams.has('cursor')?{items:s.assignments.slice(1)}:{items:s.assignments.slice(0,1),next_cursor:s.assignments[0].reviewer_id+'.'+s.assignments[0].subject_id}):{items:s.assignments})
  if(part.startsWith('/reviewer-assignments/')){
   const [, ,reviewer_id,subject_id]=part.split('/')
   if(method==='PUT')s.assignments=[{reviewer_id,subject_id,created_at:at}]
   else s.assignments=[]
   return none()
  }
  if(part==='/ownership-transfer'&&method==='GET')return s.transfer?send(s.transfer):failure(404)
  if(part==='/ownership-transfer'&&method==='POST'){s.transfer={id:id(31),from_account_id:s.account,to_account_id:data.account_id,created_at:at,expires_at:expires};return send(s.transfer,201)}
  if(part.startsWith('/ownership-transfer/')&&method==='DELETE'){s.transfer=null;return none()}
  if(part.endsWith('/accept')){if(s.transfer?.to_account_id!==s.account)return failure(403);s.owner=s.account;s.role='owner';s.members=s.members.map(m=>({...m,role:m.account_id===s.account?'owner':m.role==='owner'?'member':m.role}));s.transfer=null;return send(ws())}
  if(part==='/usage')return ['owner','coordinator'].includes(s.role)?send({month:url.searchParams.get('month'),used_ms:120000,reserved_ms:60000,open_reservations:1,monthly_limit_ms:1800000,session_limit_ms:1800000}):failure(403)
  if(part==='/audit')return s.role==='owner'?send({items:[{id:url.searchParams.has('cursor')?1:2,actor_id:id(1),action:'membership.role_changed',target_id:id(4),subject_id:null,happened_at:at}],...(url.searchParams.has('cursor')?{}:{next_cursor:'1'})}):failure(403)
  if(part==='/archive'||part==='/leave'){s.visible=false;return none()}
  return failure(404)
 })
 await context.route('**/controlled-provider',r=>r.fulfill({contentType:'text/html',body:'<h1>Controlled provider fixture</h1>'}))
 const nav=async view=>{await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:view,exact:true}).click();await page.locator('.content-heading h1').waitFor()}
 const signal=()=>page.evaluate(()=>{const c=new BroadcastChannel('screen-track.session');c.postMessage('session-changed');c.close()})
 const confirm=()=>page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click()
 await page.goto(origin+'/people?workspace='+W);await page.getByRole('heading',{name:'People',exact:true}).waitFor()
 return {context,page,s,nav,signal,confirm,ws}
}
try{
 for(const role of ['coordinator','reviewer','member']){
  const f=await fixture(role)
  try{
   const {page,s,nav}=f
   if(role==='coordinator'){await page.getByText('owner@example.test',{exact:true}).first().waitFor();await page.getByRole('button',{name:'Load more members',exact:true}).click();await page.getByText('member@example.test',{exact:true}).first().waitFor()}
   else{await page.getByText('Your role does not permit the member directory.',{exact:false}).waitFor();assert.equal(s.directoryReads,0)}
   assert.equal(await page.getByRole('button',{name:'Create invitation',exact:true}).count(),0)
   assert.equal(await page.getByLabel('Role for member@example.test',{exact:true}).count(),0)
   await nav('Settings');await page.getByRole('heading',{name:'Account',exact:true}).waitFor()
   assert.equal(await page.getByRole('button',{name:'Archive workspace',exact:true}).count(),0)
   assert.equal(await page.getByRole('heading',{name:'Audit history',exact:true}).count(),0)
   if(role==='coordinator')await page.getByText('2 active minutes used',{exact:false}).waitFor()
   else assert.equal(await page.getByRole('heading',{name:'Monthly recording usage',exact:true}).count(),0)
   result.groups.push(role+' direct-route permissions and authorized usage/directory requests')
  }finally{await f.context.close()}
 }
 const f=await fixture('owner')
 try{
  const {page,s,nav,confirm,signal}=f
  await page.getByRole('button',{name:'Load more members',exact:true}).click();await page.getByLabel('Role for member@example.test',{exact:true}).waitFor()
  await page.getByLabel('Role for member@example.test',{exact:true}).focus()
  await page.getByLabel('Role for member@example.test',{exact:true}).selectOption('coordinator')
  await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click()
  assert.equal(s.members[3].role,'member');assert.equal(await page.getByLabel('Role for member@example.test',{exact:true}).evaluate(e=>e===document.activeElement),true)
  await page.getByLabel('Role for member@example.test',{exact:true}).selectOption('coordinator');await confirm()
  await page.getByText('Changes saved.',{exact:true}).waitFor();assert.equal(s.members[3].role,'coordinator')
  await page.getByRole('button',{name:'Load more members',exact:true}).click()
  await page.getByLabel('Reviewer',{exact:true}).selectOption(id(3));await page.getByLabel('Recorder',{exact:true}).selectOption(id(4))
  await page.getByRole('button',{name:'Add assignment',exact:true}).click()
  await page.getByRole('button',{name:'Remove assignment',exact:true}).waitFor()
  await page.getByRole('button',{name:'Remove assignment',exact:true}).click();await confirm()
  await page.getByRole('button',{name:'Remove assignment',exact:true}).waitFor({state:'detached'})
  s.assignments=[{reviewer_id:id(3),subject_id:id(4),created_at:at},{reviewer_id:id(3),subject_id:id(2),created_at:at}]
  await page.getByRole('button',{name:'Refresh assignments',exact:true}).click();await page.getByRole('button',{name:'Load more assignments',exact:true}).click()
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].filter(b=>b.textContent==='Remove assignment').length===2)
  s.assignments=[];await page.getByRole('button',{name:'Refresh assignments',exact:true}).click()
  s.invites=[21,22].map(n=>({id:id(n),email:'page'+n+'@example.test',role:'member',created_at:at,expires_at:expires,accepted_at:null,revoked_at:at}))
  await page.getByRole('button',{name:'Refresh invitations',exact:true}).click();await page.getByRole('button',{name:'Load more invitations',exact:true}).click()
  await page.getByText('page22@example.test',{exact:true}).waitFor()
  result.groups.push('owner role confirmation/cancel, paginated invitations/assignments and reviewer assignment lifecycle')
  s.lostInvite=true
  await page.getByLabel('Invitation email',{exact:true}).fill('member@example.test')
  await page.getByRole('button',{name:'Create invitation',exact:true}).click()
  await page.getByRole('button',{name:'Retry invitation',exact:true}).waitFor()
  await page.getByRole('button',{name:'Retry invitation',exact:true}).click()
  await page.getByRole('button',{name:'Copy invitation code',exact:true}).waitFor()
  assert.equal(s.inviteTokens.length,2);assert.equal(s.inviteTokens[0],s.inviteTokens[1])
  assert.match(s.inviteTokens[0],/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
  await page.evaluate(()=>window.__copyDenied=true);await page.getByRole('button',{name:'Copy invitation code',exact:true}).click()
  await page.getByRole('alert').filter({hasText:'Clipboard access was denied'}).waitFor()
  await page.evaluate(()=>window.__copyDenied=false);await page.getByRole('button',{name:'Copy invitation code',exact:true}).click()
  await page.getByRole('status').filter({hasText:'Invitation code copied.'}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Copy invitation code',exact:true}).count(),0)
  assert.equal(await page.evaluate(()=>window.__copied.length),43)
  assert.ok(!page.url().includes(s.inviteTokens[0]));assert.equal(await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(v=>v.includes(window.__copied))),false)
  await page.getByRole('button',{name:'Revoke',exact:true}).click();await confirm()
  await page.getByText('Revoked',{exact:true}).waitFor()
  result.groups.push('canonical secret, lost acknowledgement retry identity, explicit copy denial/retry/clear and revocation without email claim')
  s.mutationStatus=403
  await page.getByLabel('Invitation email',{exact:true}).fill('member@example.test');await page.getByRole('button',{name:'Create invitation',exact:true}).click()
  await page.getByRole('alert').filter({hasText:'Confirm identity'}).waitFor()
  const attempts=result.network.filter(n=>n.method==='POST'&&n.path.endsWith('/invitations')).length
  await page.waitForTimeout(200);assert.equal(result.network.filter(n=>n.method==='POST'&&n.path.endsWith('/invitations')).length,attempts)
  await page.locator('#main-content .error-notice').filter({hasText:'Confirm identity'}).getByRole('button',{name:'Confirm identity',exact:true}).click()
  await page.getByRole('heading',{name:'Controlled provider fixture',exact:true}).waitFor();s.mutationStatus=0
  await page.goto(origin+'/people?workspace='+W);await page.getByLabel('Invitation email',{exact:true}).waitFor()
  assert.equal(await page.getByLabel('Invitation email',{exact:true}).inputValue(),'')
  assert.equal(result.network.filter(n=>n.method==='POST'&&n.path.endsWith('/invitations')).length,attempts)
  result.groups.push('fresh-MFA-required response is explicit and never auto-submits')
  await nav('Settings');await page.getByRole('heading',{name:'Ownership & access',exact:true}).waitFor()
  await page.getByRole('button',{name:'Load more eligible members',exact:true}).click()
  await page.getByLabel('New owner',{exact:true}).selectOption(id(4));s.mutationStatus=409
  await page.getByRole('button',{name:'Request ownership transfer',exact:true}).click();await confirm();await page.getByRole('alert').filter({hasText:'409'}).waitFor();assert.equal(await page.locator('.management-feedback').evaluate(e=>e===document.activeElement),true);assert.equal(s.transfer,null);s.mutationStatus=0
  await page.getByRole('button',{name:'Request ownership transfer',exact:true}).click();await confirm()
  await page.getByRole('button',{name:'Cancel transfer',exact:true}).waitFor()
  await page.getByRole('button',{name:'Cancel transfer',exact:true}).click();await confirm()
  await page.getByRole('button',{name:'Request ownership transfer',exact:true}).waitFor()
  await page.getByRole('button',{name:'Load more audit',exact:true}).click()
  await page.waitForFunction(()=>document.querySelectorAll('table').length>0)
  result.groups.push('owner pending/cancel transfer, paginated audit and active-time usage')
  await page.getByLabel('Workspace name',{exact:true}).fill('Management renamed')
  await page.getByLabel('Workspace time zone',{exact:true}).fill('Asia/Kolkata')
  await page.getByRole('button',{name:'Save workspace settings',exact:true}).click()
  await page.waitForFunction(()=>document.getElementById('settings-name')?.value==='Management renamed')
  assert.equal(s.zone,'Asia/Kolkata')
  result.groups.push('owner workspace name/timezone update revalidates the canonical workspace')
  result.nativeWindowCheck={status:'NOT_RUN',reason:'Headless mode has no genuine desktop window'}
  if(process.env.RECORDER_HEADLESS!=='1'){
  const cdp=await f.context.newCDPSession(page),{windowId,bounds}=await cdp.send('Browser.getWindowForTarget')
  result.normalWindows=[]
  try{for(const next of [{windowState:'normal',width:1100,height:800},{windowState:'maximized'},{windowState:'normal',width:1280,height:900}]){
   await setNativeWindowBounds(cdp,windowId,next);await page.waitForTimeout(200)
   const m=await page.evaluate(()=>({inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,root:document.getElementById('root').getBoundingClientRect().width}))
   assert.equal(m.client,m.scroll);assert.ok(Math.abs(m.root-m.client)<=1);result.normalWindows.push(m)
  }}finally{await setNativeWindowBounds(cdp,windowId,{windowState:'normal'});await setNativeWindowBounds(cdp,windowId,bounds);await cdp.detach()}
  result.nativeWindowCheck={status:'PASS'}
  }
  for(const theme of ['light','dark'])for(const size of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080},{width:760,height:800}])for(const view of ['People','Settings']){
   await nav(view);await page.locator('#theme-select').selectOption(theme);await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme)
   await page.setViewportSize(size)
   const m=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,root:document.getElementById('root').getBoundingClientRect().width}))
   assert.equal(m.client,m.scroll);result.layouts.push({theme,view,...size,...m})
   await page.screenshot({path:fileURLToPath(evidenceURL('management-'+theme+'-'+view.toLowerCase()+'-'+size.width+'.png')),fullPage:true})
  }
  await page.getByRole('button',{name:'Archive workspace',exact:true}).click();await confirm()
  await page.getByRole('heading',{name:'Overview',exact:true}).waitFor()
  assert.equal(s.visible,false);assert.equal(await page.getByRole('option',{name:/Personal fixture/}).count(),1)
  result.groups.push('confirmed archive returns to personal workspace without local-data deletion')
 }finally{await f.context.close()}
 const j=await fixture('member')
 try{
  const {page,s}=j,token=randomBytes(32).toString('base64url')
  await page.getByLabel('Workspace',{exact:true}).selectOption('join')
  await page.getByLabel('Invitation code',{exact:true}).fill(token)
  for(const status of [404,403,409]){s.joinStatus=status;await page.getByRole('button',{name:'Join workspace',exact:true}).click();await page.getByRole('alert').filter({hasText:String(status)}).waitFor()}
  s.joinStatus=0;s.joinLost=true;await page.getByRole('button',{name:'Join workspace',exact:true}).click()
  await page.getByRole('alert').waitFor();await page.getByRole('button',{name:'Join workspace',exact:true}).click()
  await page.waitForURL(u=>u.searchParams.get('workspace')===J)
  assert.equal(await page.getByLabel('Invitation code',{exact:true}).count(),0)
  assert.ok(!page.url().includes(token))
  result.groups.push('Join missing/revoked, wrong-account, limit, lost-ack retry and authorized selected workspace')
 }finally{await j.context.close()}
 const cancelCase=await fixture('owner')
 try{
  const {page,s,signal}=cancelCase
  s.holdInvite=true;await page.getByLabel('Invitation email',{exact:true}).fill('member@example.test')
  await page.getByRole('button',{name:'Create invitation',exact:true}).click()
  for(let i=0;i<100&&!s.releaseInvite;i++)await page.waitForTimeout(20)
  const enabled=await page.getByRole('button',{name:'Cancel invitation intent',exact:true}).isEnabled()
  if(!enabled){s.releaseInvite?.();assert.equal(enabled,true,'Pending invitation must be cancellable without retaining its secret')}
  s.cancelledInvite=true;await page.getByRole('button',{name:'Cancel invitation intent',exact:true}).click();s.releaseInvite?.()
  await page.waitForTimeout(150);assert.equal(await page.getByRole('button',{name:'Copy invitation code',exact:true}).count(),0)
  assert.equal(await page.getByLabel('Invitation email',{exact:true}).inputValue(),'');s.releaseInvite=null
  await page.getByLabel('Invitation email',{exact:true}).fill('member@example.test')
  await page.getByRole('button',{name:'Create invitation',exact:true}).click()
  for(let i=0;i<100&&!s.releaseInvite;i++)await page.waitForTimeout(20)
  s.role='coordinator';s.owner=id(2);await signal()
  await page.getByRole('banner').getByText('Management coordinator',{exact:true}).waitFor()
  s.releaseInvite?.();await page.waitForTimeout(150)
  assert.equal(await page.getByRole('button',{name:'Copy invitation code',exact:true}).count(),0)
  assert.equal(await page.getByLabel('Invitation email',{exact:true}).count(),0)
  result.groups.push('pending invitation cancellation and late response after role loss cannot retain or resurrect a secret')
 }finally{cancelCase.s.releaseInvite?.();await cancelCase.context.close()}
 const recipient=await fixture('reviewer')
 try{
  const {page,s,nav,signal,confirm}=recipient
  s.transfer={id:id(31),from_account_id:id(1),to_account_id:id(4),created_at:at,expires_at:expires}
  await nav('Settings');await page.getByText('Pending transfer to',{exact:false}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Accept ownership',exact:true}).count(),0)
  s.account=id(4);s.role='member';await signal()
  await page.getByRole('banner').getByText('Management member',{exact:true}).waitFor()
  await chooseWorkspace(page,'Management fixture');await nav('Settings')
  await page.getByRole('button',{name:'Accept ownership',exact:true}).click();await confirm()
  await page.getByRole('button',{name:'Archive workspace',exact:true}).waitFor();assert.equal(s.owner,id(4))
  result.groups.push('only intended recipient can accept; confirmed acceptance refreshes actual role/navigation')
 }finally{await recipient.context.close()}
 const leaving=await fixture('member')
 try{
  await leaving.nav('Settings')
  await leaving.page.getByRole('button',{name:'Leave workspace',exact:true}).click()
  await leaving.page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(leaving.s.visible,true)
  await leaving.page.getByRole('button',{name:'Leave workspace',exact:true}).click();await leaving.confirm()
  await leaving.page.getByRole('heading',{name:'Overview',exact:true}).waitFor();assert.equal(leaving.s.visible,false)
  result.groups.push('leave confirmation/cancellation and return to preserved personal workspace')
 }finally{await leaving.context.close()}
 const storage=await fixture('member',{blockedStorage:true})
 try{
  await storage.nav('Settings');await chooseWorkspace(storage.page,'Personal fixture')
  await storage.page.locator('#settings-theme').selectOption('dark');await storage.page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
  assert.equal(await storage.page.getByRole('button',{name:'Archive workspace',exact:true}).count(),0);assert.equal(await storage.page.getByRole('button',{name:'Leave workspace',exact:true}).count(),0)
  await storage.page.reload();await storage.page.getByRole('heading',{name:'Settings',exact:true}).waitFor()
  result.groups.push('throwing optional storage preserves rendering; personal lifecycle actions absent')
 }finally{await storage.context.close()}
 const assets=result.network.filter(n=>/\.(js|css|wasm)$/.test(n.path));assert.ok(assets.length>=2);assert.ok(assets.every(n=>n.status===200))
 assert.deepEqual(result.errors,[]);result.completed=true
}finally{await writeFile(evidenceURL('management.json'),JSON.stringify(result,null,2));await browser.close()}
console.log(JSON.stringify({groups:result.groups,completed:result.completed,errors:result.errors}))
