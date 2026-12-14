import {installControlledFolder,prepareRecordingFolder} from './support/controlled-folder.mjs'
import assert from 'node:assert/strict'
import {setNativeWindowBounds} from './support/native-window.mjs'
import {createRequire} from 'node:module'
import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import {overview,chooseWorkspace,openLatest,deviceOptions} from './support/ui-navigation.mjs'
import {verifyPlayback} from './support/playback.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'}))
const context=await browser.newContext({viewport:null}),page=await context.newPage()
page.setDefaultTimeout(20000)
const A='11111111-1111-4111-8111-111111111111',P='22222222-2222-4222-8222-222222222222',W='33333333-3333-4333-8333-333333333333',B='44444444-4444-4444-8444-444444444444'
const ids=['55555555-5555-4555-8555-555555555555','66666666-6666-4666-8666-666666666666']
let account=A,signed=true,hold=false,release,denied=false
const user=()=>({id:account,email:'ui-'+(account===A?'a':'b')+'@example.test',display_name:'Controlled UI account '+(account===A?'A':'B'),elevated:true})
const personal={id:P,name:'Personal workspace',kind:'personal',role:'owner',owner_id:A,time_zone:'America/Los_Angeles',created_at:'2024-01-01T00:00:00Z'}
const business={...personal,id:W,name:'A business workspace with a deliberately long but readable name',kind:'business',role:'reviewer'}
const other={...personal,id:'77777777-7777-4777-8777-777777777777',name:'Another business fixture',kind:'business'}
let workspaces=[personal,business,other]
const rows=ids.map((id,i)=>({id,account_id:A,workspace_id:W,mode:i?'fast':'both',status:'local_finalized',active_ms:61000,started_at:'2024-03-01T00:30:00Z',closed_at:'2024-03-01T00:31:01Z',cloud_available:true,cloud_playable:false,media_protection:'encrypted_v1'}))
const legacy={...rows[1],id:'99999999-9999-4999-8999-999999999999',media_protection:'legacy_plaintext',cloud_playable:true}
const legacyBytes=await readFile(new URL('../../server/internal/media/testdata/canvas-h264.mp4',import.meta.url))
const result={controlledIdentity:true,controlledMedia:true,realWASM:true,groups:[],errors:[],expectedHTTP:[],requests:[],layouts:[],browser:browser.version(),external:[]}
page.on('pageerror',e=>result.errors.push(e.message))
page.on('console',m=>{if(m.type()==='error'){if(/^Failed to load resource:.*(401|403|404|503)/.test(m.text()))result.expectedHTTP.push(m.text());else result.errors.push(m.text())}})
page.on('response',r=>{const u=new URL(r.url());result.requests.push({method:r.request().method(),path:u.pathname,status:r.status()})})
await context.route('**/*',async route=>{
 const request=route.request(),u=new URL(request.url())
 if(u.origin!==origin){result.external.push(u.origin);return route.abort()}
 if(!u.pathname.startsWith('/api/'))return route.continue()
 const path=u.pathname
 if(path==='/api/v1/recordings/summary')return route.fulfill({json:{visible_business_sessions:account===A?3:0}})
 if(path==='/api/v1/me')return route.fulfill({status:signed?200:401,json:signed?user():{code:'unauthenticated',message:'Controlled expired session'}})
 if(path==='/api/v1/me/signing-keys')return route.fulfill({json:{items:[]}})
 if(path==='/api/v1/auth/logout'){signed=false;return route.fulfill({status:204})}
 if(path==='/api/v1/workspaces'){
  if(request.method()==='POST'){const body=request.postDataJSON();const added={...personal,id:'88888888-8888-4888-8888-888888888888',name:body.name,kind:'business',time_zone:body.time_zone};workspaces=[...workspaces,added];return route.fulfill({status:201,json:added})}
  return route.fulfill({json:{items:account===A?workspaces:[{...personal,owner_id:B}]}})
 }
 const w=workspaces.find(w=>path==='/api/v1/workspaces/'+w.id)
 if(w)return route.fulfill({json:w})
 if(path.includes('/calendar'))return route.fulfill({json:{month:u.searchParams.get('month'),time_zone:workspaces.find(w=>w.id===path.split('/')[4])?.time_zone??'UTC',days:path.split('/')[4]===W&&u.searchParams.get('month')==='2024-02'?[{day:'2024-02-29',sessions:2}]:[]}})
 if(path.endsWith('/recordings/'+legacy.id+'/media/fast'))return route.fulfill({status:200,headers:{'Content-Type':'video/mp4','Cache-Control':'private, no-store','Content-Length':String(legacyBytes.length)},...(request.method()==='HEAD'?{}:{body:legacyBytes})})
 if(path.endsWith('/encryption')){
  const parts=path.split('/'),r=rows.find(r=>r.id===parts.at(-4)),kind=parts.at(-2)
  return route.fulfill({json:{state:'ready',verification:'ciphertext_signature',public_key:{kty:'OKP',crv:'Ed25519',x:'controlled-unavailable-device'},encryption:{account_id:A,workspace_id:W,recording_id:r?.id,artifact:kind,key_envelopes:[]}}})
 }
 if(path.endsWith('/recordings')){
  if(hold)await new Promise(resolve=>{release=resolve})
  if(denied)return route.fulfill({status:403,json:{code:'denied',message:'Controlled history denial'}})
  const matching=path.split('/')[4]===W&&(u.searchParams.get('month')==='2024-02'||u.searchParams.get('date')==='2024-02-29'||(!u.searchParams.has('month')&&!u.searchParams.has('date')))
  return route.fulfill({json:matching?u.searchParams.has('cursor')?{items:[rows[0],rows[1]]}:{items:[rows[0]],next_cursor:'opaque-next'}:{items:[]}})
 }
 const record=[...rows,legacy].find(r=>path.endsWith('/recordings/'+r.id))
 return route.fulfill({status:record?200:404,json:record??{code:'not_found',message:'Controlled unavailable artifact'}})
})
await installControlledFolder(context);await context.addInitScript(()=>{
 window.__sourceGrants=0;window.__sampleReads=0
 const toBlob=HTMLCanvasElement.prototype.toBlob
 HTMLCanvasElement.prototype.toBlob=function(...args){window.__sampleReads++;return toBlob.apply(this,args)}
 Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{window.__sourceGrants++;const c=document.createElement('canvas');c.width=640;c.height=480;const g=c.getContext('2d');g.fillStyle='#3155a6';g.fillRect(0,0,640,480);window.__source=c.captureStream(5);return window.__source}})
})
try{
 await page.goto(origin);await page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
 assert.equal(new URL(page.url()).searchParams.get('workspace'),P)
 assert.equal(await page.getByRole('option',{name:/Personal workspace/}).count(),1)
 await chooseWorkspace(page,business.name)
 await page.goto(origin+'/recordings?workspace='+W+'&month=2024-02')
 await page.locator('.recordings-table tbody tr').first().waitFor()
 assert.equal(await page.locator('.recordings-table tbody tr').count(),1)
 const beforePages=result.requests.filter(r=>r.path.endsWith('/recordings')).length
 await page.getByRole('button',{name:'Load more recordings',exact:true}).click()
 await page.waitForFunction(()=>document.querySelectorAll('.recordings-table tbody tr').length===2)
 assert.equal(result.requests.filter(r=>r.path.endsWith('/recordings')).length,beforePages+1)
 await page.getByLabel('Search loaded recordings',{exact:true}).fill('fast')
 assert.equal(await page.locator('.recordings-table tbody tr').count(),1)
 await page.getByLabel('Search loaded recordings',{exact:true}).fill('')
 await page.getByRole('button',{name:'2024-02-28 · 0 recordings',exact:true}).focus();await page.keyboard.press('ArrowRight')
 assert.equal(await page.locator(':focus').getAttribute('data-day'),'2024-02-29');await page.keyboard.press('Enter')
 await page.locator('.recordings-table tbody tr').first().waitFor()
 assert.equal(new URL(page.url()).searchParams.get('date'),'2024-02-29')
 await openLatest(page)
 await page.getByText('This profile does not hold the decryption key for this server copy.',{exact:false}).first().waitFor()
 assert.equal(await page.getByRole('button',{name:/Play encrypted server/}).count(),0)
 await page.reload();await page.getByText('This profile does not hold the decryption key for this server copy.',{exact:false}).first().waitFor()
 result.groups.push('bounded cursor history, scoped search, timezone calendar, Both deduplication, reload and truthful key-unavailable details')
 await page.goBack();await page.getByRole('heading',{name:'Recordings',exact:true}).waitFor()
 await page.goForward();await page.locator('.recording-detail').waitFor()
 await page.goto(origin+'/recordings?workspace='+W+'&month=2024-02&recording='+legacy.id)
 await page.getByRole('button',{name:'Play private server video',exact:true}).click()
 const legacyVideo=page.getByLabel('Private legacy recording');await legacyVideo.waitFor()
 result.legacyPlayback=await verifyPlayback(legacyVideo);assert.equal(result.legacyPlayback.ended,true)
 await page.getByRole('button',{name:'Close legacy playback',exact:true}).click()
 result.groups.push('legacy plaintext HEAD/GET and decoded playback use the existing committed media fixture, separately from encrypted availability')
 await overview(page);await chooseWorkspace(page,personal.name)
 await page.getByLabel('Workspace',{exact:true}).selectOption('join');await page.getByRole('heading',{name:'Join workspace',exact:true}).waitFor()
 await page.getByRole('button',{name:'Cancel',exact:true}).click();await page.waitForFunction(()=>document.activeElement?.id==='workspace-select',{},{timeout:1500});assert.equal(await page.locator(':focus').getAttribute('id'),'workspace-select')
 await page.getByLabel('Workspace',{exact:true}).selectOption('create')
 await page.getByLabel('Workspace name',{exact:true}).fill('Controlled created workspace')
 await page.getByLabel('Time zone',{exact:true}).fill('UTC');await page.getByRole('button',{name:'Create workspace',exact:true}).click()
 await page.getByRole('status').filter({hasText:'Workspace created.'}).waitFor()
 await page.waitForURL(url=>url.searchParams.get('workspace')==='88888888-8888-4888-8888-888888888888')
 assert.equal(new URL(page.url()).searchParams.get('workspace'),'88888888-8888-4888-8888-888888888888')
 result.groups.push('Back/Forward, create business workspace and honest reserved Join/People/Settings')
 await chooseWorkspace(page,personal.name)
 await deviceOptions(page);await page.getByRole('button',{name:'Change for this recording',exact:true}).click()
 await page.getByText('Destination · this recording only',{exact:true}).waitFor()
 await prepareRecordingFolder(page);await page.getByRole('button',{name:'Start recording',exact:true}).click();await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 await page.waitForTimeout(1400)
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Recordings',exact:true}).click()
 await chooseWorkspace(page,other.name);await page.getByLabel('Theme',{exact:true}).selectOption('dark')
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
 await page.getByRole('button',{name:'Pause',exact:true}).waitFor()
 assert.match(await page.getByLabel('Current recording').innerText(),/Personal workspace/)
 assert.equal(await page.evaluate(()=>window.__sourceGrants),1)
 await page.getByRole('button',{name:'Pause',exact:true}).click()
 const paused=await page.getByLabel('Current recording').innerText(),sampleReads=await page.evaluate(()=>window.__sampleReads)
 await page.waitForTimeout(1200)
 const stillPaused=await page.getByLabel('Current recording').innerText()
 assert.equal(stillPaused.match(/([0-9.]+) active seconds/)[1],paused.match(/([0-9.]+) active seconds/)[1])
 assert.match(stillPaused,/^Paused/);assert.equal(await page.evaluate(()=>window.__sampleReads),sampleReads,'No new frame read begins during pause; an already accepted sample may finish committing')
 await page.getByRole('button',{name:'Resume',exact:true}).click();await page.waitForTimeout(1200)
 await page.getByRole('button',{name:'Stop',exact:true}).click()
 assert.equal(await page.evaluate(()=>window.__source.getTracks().every(t=>t.readyState==='ended')),true)
 await chooseWorkspace(page,personal.name);await openLatest(page)
 await page.getByRole('button',{name:'Play local Fast',exact:true}).waitFor({timeout:120000})
 await page.getByRole('button',{name:'Play local Fast',exact:true}).click()
 const video=page.getByLabel('Locally decrypted timelapse');await video.waitFor()
 result.playback=await verifyPlayback(video)
 assert.equal(result.playback.ended,true)
 result.saved=await page.evaluate(async()=>{const db=await new Promise(resolve=>{const q=indexedDB.open('screen-track-recorder-v1');q.onsuccess=()=>resolve(q.result)});const rows=await new Promise(resolve=>{const q=db.transaction('records').objectStore('records').getAll();q.onsuccess=()=>resolve(q.result)});return Promise.all(rows.map(async r=>({account:r.account,workspace:r.workspace,encrypted:new TextDecoder().decode(await r.blob.slice(0,4).arrayBuffer())==='STE1'})))})
 assert.ok(result.saved.length===1&&result.saved[0].encrypted&&result.saved[0].workspace===P)
 await page.getByRole('button',{name:'Close playback',exact:true}).click()
 result.groups.push('real app-served WASM, encrypted local save/playback and capture preserved across route/workspace/theme/focus changes')
 await overview(page)
 await page.getByRole('button',{name:/· 1 recordings$/}).waitFor()
 result.personalCompletedCount=await page.getByRole('button',{name:/· 1 recordings$/}).count();assert.equal(result.personalCompletedCount,1)
 await page.getByLabel('Recording totals',{exact:true}).getByText('Personal recordings in this profile:',{exact:false}).filter({hasText:'1'}).waitFor()
 await page.getByLabel('Recording totals',{exact:true}).getByText('Business recordings visible to you:',{exact:false}).filter({hasText:'3'}).waitFor()
 result.profileSummary={personal:1,business:3}
 hold=true;await page.getByLabel('Workspace',{exact:true}).selectOption(W);await page.waitForTimeout(250)
 await chooseWorkspace(page,personal.name);hold=false;release?.();await page.waitForTimeout(300)
 assert.equal(await page.locator('.recordings-table tbody tr').count(),1)
 assert.equal(await page.getByText('Received · encrypted',{exact:true}).count(),0)
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Recordings',exact:true}).click()
 const focused=page.getByRole('button',{name:/Previous month/});await focused.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');assert.equal(await focused.evaluate(e=>e.matches(':focus-visible')),true)
 result.groups.push('late workspace replies fenced and visible keyboard focus')
 // Verify actual headed window geometry before introducing fixed test CSS viewports.
 result.nativeWindowCheck={status:'NOT_RUN',reason:'Headless mode has no genuine desktop window'}
 if(process.env.RECORDER_HEADLESS!=='1'){
  const cdp=await context.newCDPSession(page),{windowId,bounds}=await cdp.send('Browser.getWindowForTarget')
  result.normalWindows=[]
  try{for(const next of [{windowState:'normal',width:1100,height:800},{windowState:'maximized'},{windowState:'normal',width:1280,height:900}]){
   await setNativeWindowBounds(cdp,windowId,next);await page.waitForTimeout(200)
   const m=await page.evaluate(()=>({inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,root:document.getElementById('root').getBoundingClientRect().width,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,scale:visualViewport.scale}))
   assert.equal(m.client,m.scroll);assert.ok(Math.abs(m.root-m.client)<=1,'Root fills viewport within subpixel rounding at Windows display scaling');result.normalWindows.push(m)
  }
  await page.screenshot({path:fileURLToPath(evidenceURL('ui-normal-window.png')),fullPage:true})
  }finally{await setNativeWindowBounds(cdp,windowId,{windowState:'normal'});await setNativeWindowBounds(cdp,windowId,bounds);await cdp.detach()}
 }
 if(process.env.RECORDER_HEADLESS!=='1')result.nativeWindowCheck={status:'PASS'}
 // One batched render set; fixed-size contexts are owned and closed below.
 for(const theme of ['light','dark'])for(const size of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080},{width:760,height:800}]){
  await page.getByLabel('Theme',{exact:true}).selectOption(theme);await page.setViewportSize(size)
  for(const view of ['Overview','Recordings']){
   await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:view,exact:true}).click()
   const metric=await page.evaluate(()=>({inner:[innerWidth,innerHeight],client:[document.documentElement.clientWidth,document.documentElement.clientHeight],scroll:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],root:document.getElementById('root').getBoundingClientRect().toJSON(),theme:document.documentElement.dataset.theme,scale:visualViewport.scale}))
   assert.equal(metric.client[0],metric.scroll[0]);assert.ok(Math.abs(metric.root.width-metric.client[0])<=1,'Root fills CSS viewport');result.layouts.push({view,...size,...metric})
   await page.screenshot({path:fileURLToPath(evidenceURL('ui-'+theme+'-'+view.toLowerCase()+'-'+size.width+'.png')),fullPage:true})
  }
 }
 await page.setViewportSize({width:1366,height:768});await page.evaluate(()=>document.documentElement.style.zoom='2')
 const zoom=await page.evaluate(()=>({zoom:getComputedStyle(document.documentElement).zoom,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}))
 assert.equal(zoom.client,zoom.scroll);result.cssZoom200=zoom
 await page.screenshot({path:fileURLToPath(evidenceURL('ui-css-zoom200.png')),fullPage:true})
 await page.evaluate(()=>document.documentElement.style.zoom='')
 await page.setViewportSize({width:1440,height:900})
 await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
 assert.equal(await page.locator('.recordings-table').count(),0)
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[]);result.completed=true
 result.groups.push('light/dark viewport matrix, 200% CSS zoom, logout and private-state cleanup')
}finally{
 release?.();await writeFile(evidenceURL('core-ui.json'),JSON.stringify(result,null,2));await context.close();await browser.close()
}
console.log(JSON.stringify({groups:result.groups,completed:result.completed,errors:result.errors}))
