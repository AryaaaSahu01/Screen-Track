// Unmocked retained Keycloak/API journey. No routes, issuer or credential forms are substituted.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {setNativeWindowBounds} from './support/native-window.mjs'
import {atBrowserZoom} from './support/browser-zoom.mjs'
import {origin,browserExecutable,evidenceURL as evidenceLocation,ownBrowser} from './support/browser-configuration.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const evidenceURL=name=>fileURLToPath(evidenceLocation(name))
const settings=Object.fromEntries((await readFile(new URL('../../server/.env.pilot',import.meta.url),'utf8')).trim().split(/\r?\n/).map(line=>{const i=line.indexOf('=');return [line.slice(0,i),line.slice(i+1)]}))
const contexts=new Set()
const result={actualProvider:true,controlledAPI:false,nativeRecorderProof:false,flows:[],pageErrors:[],unexpectedConsole:[],network:[],themeApplied:false,status:'RUNNING'}
function watch(page){
 page.on('pageerror',err=>result.pageErrors.push(err.name))
 page.on('console',msg=>{if(msg.type()==='error'&&!/401|404/.test(msg.text()))result.unexpectedConsole.push(msg.text().replace(/https?:\/\/\S+/g,'[URL]'))})
 page.on('response',response=>{const u=new URL(response.url());if(u.origin===origin||u.origin==='http://localhost:8280')result.network.push({method:response.request().method(),path:u.pathname,status:response.status()})})
}
try{
 for(const theme of ['light','dark']){
  const context=await ownBrowser(chromium.launchPersistentContext(fileURLToPath(evidenceLocation('account-profile-'+theme)),{executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1',viewport:null,colorScheme:theme}));contexts.add(context)
  const page=await context.newPage();page.setDefaultTimeout(30000);watch(page)
  const flow={theme}
  try{
   await page.goto(origin);await page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
   assert.equal(await page.getByLabel('Account appearance',{exact:true}).count(),0)
   await page.screenshot({path:evidenceURL('actual-entry-'+theme+'.png')})
   await page.getByRole('link',{name:'Create account',exact:true}).click()
   await page.getByText('Registration is not enabled. This form is a preview.',{exact:true}).waitFor()
   assert.equal(await page.locator('.auth-status').count(),1);assert.equal(await page.getByRole('alert').count(),0)
   await page.screenshot({path:evidenceURL('actual-signup-'+theme+'.png')})
   await page.getByRole('link',{name:'Sign in',exact:true}).click()
   await page.locator('#username').waitFor()
   assert.equal(new URL(page.url()).origin,'http://localhost:8280')
   flow.themeApplied=await page.locator('link[rel=stylesheet]').evaluateAll(nodes=>nodes.some(n=>new URL(n.href).pathname.includes('/login/screen-track/')))
   flow.providerPreference=await page.evaluate(()=>document.documentElement.dataset.themePreference??null)
   flow.deferredLinksAbsent=await page.locator('#kc-registration-container,#kc-registration,[href*="reset-credentials"]').count()===0
   assert.equal(flow.deferredLinksAbsent,true)
   if(flow.themeApplied){assert.equal(await page.locator('html').evaluate(e=>e.classList.contains('pf-v5-theme-dark')),true);const back=await page.getByRole('link',{name:'Back to sign in',exact:true}).getAttribute('href');const target=new URL(back);assert.equal(target.origin,origin);assert.equal(target.pathname,'/');assert.equal(target.search,'');assert.equal(target.hash,'')}
   await page.screenshot({path:evidenceURL('actual-provider-'+theme+'.png')})
   if(process.env.RECORDER_HEADLESS!=='1'){
    const cdp=await context.newCDPSession(page),{windowId,bounds}=await cdp.send('Browser.getWindowForTarget')
    const measure=()=>page.evaluate(()=>({width:innerWidth,outer:outerWidth,dpr:devicePixelRatio,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,cssZoom:getComputedStyle(document.documentElement).zoom}))
    flow.windows=[]
    try{
     for(const next of [{windowState:'normal',width:1366,height:900},{windowState:'maximized'},{windowState:'normal',width:820,height:800}]){
      await setNativeWindowBounds(cdp,windowId,next);await page.waitForFunction(()=>Math.abs(innerWidth-outerWidth)<80)
      const m=await measure();assert.equal(m.client,m.scroll);flow.windows.push(m)
     }
     await page.locator('#username').focus();await page.keyboard.press('Tab')
     assert.equal(await page.locator('#password').evaluate(e=>document.activeElement===e),true);flow.keyboard=true
     await setNativeWindowBounds(cdp,windowId,{windowState:'normal',width:1280,height:900})
     const before=await measure()
     await atBrowserZoom(context,page,200,async()=>{const m=await measure();assert.equal(m.client,m.scroll);assert.equal(m.cssZoom,'1');assert.ok(Math.abs(m.dpr/before.dpr-2)<.01);flow.zoom200=m;await page.screenshot({path:evidenceURL('actual-provider-zoom200-'+theme+'.png')})},{edge:/msedge/i.test(browserExecutable)})
    }finally{await setNativeWindowBounds(cdp,windowId,bounds);await cdp.detach()}
   }else flow.nativeWindows='NOT_RUN headless'
   await page.locator('#username').fill('member')
   if(theme==='light'){
    await page.locator('#password').fill('invalid-ui-test-'+Date.now());await page.locator('#kc-login').click()
    await page.waitForFunction(()=>document.querySelector('[aria-invalid="true"]'))
    await page.locator('#password').fill('')
    await page.screenshot({path:evidenceURL('actual-provider-invalid.png')})
    flow.invalidCredentials=true
    await context.clearCookies({name:'screen_track_flow'})
   }
   await page.locator('#password').fill(settings.PILOT_MEMBER_LOGIN_PASSWORD);await page.locator('#kc-login').click()
   await page.waitForURL(u=>u.origin===origin)
   if(theme==='light'){
    await page.getByText('Sign-in could not be completed. Choose Sign in to try again when you’re ready.',{exact:true}).waitFor()
    assert.equal((await context.request.get(origin+'/api/v1/me')).status(),401)
    assert.equal(new URL(page.url()).pathname,'/');flow.expiredFlowRecovery=true
    await page.getByRole('button',{name:'Sign in',exact:true}).click()
   }
   await page.getByRole('heading',{name:'Overview',exact:true}).waitFor()
   const actor=await page.evaluate(async()=>{const r=await fetch('/api/v1/me');const x=await r.json();return {status:r.status,expected:x.email==='member@example.test',elevated:x.elevated}})
   assert.equal(actor.status,200);assert.equal(actor.expected,true);flow.sessionRestored=true
   await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
   assert.equal((await context.request.get(origin+'/api/v1/me')).status(),401);flow.logout=true
   await page.getByRole('button',{name:'Sign in',exact:true}).click()
   await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();flow.signInAgain=true
   await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.getByRole('button',{name:'Sign in',exact:true}).waitFor()
   result.flows.push(flow)
  }finally{await context.close();contexts.delete(context)}
 }
 result.themeApplied=result.flows.every(f=>f.themeApplied)
 assert.deepEqual(result.pageErrors,[]);assert.deepEqual(result.unexpectedConsole,[])
 result.status=result.themeApplied?'PASS':'DEFERRED_THEME_APPLICATION'
}catch(error){result.status='FAIL';result.failureClass=error.name;}finally{for(const context of contexts)await context.close();await writeFile(evidenceURL('account-provider.json'),JSON.stringify(result,null,2))}
if(result.status==='FAIL')throw Error('Real-provider account check failed; inspect sanitized result. No secret arguments exported.')
if(result.status!=='PASS')throw Error('Actual provider flows passed; retained realm theme activation is explicitly deferred by the user. See sanitized account-provider.json.')
console.log(JSON.stringify({status:result.status,flows:result.flows}))
