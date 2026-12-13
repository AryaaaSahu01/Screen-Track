// CSS preview on real, unmocked Keycloak DOM; never claim realm activation.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {origin,browserExecutable,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
import {setNativeWindowBounds} from './support/native-window.mjs'
import {atBrowserZoom} from './support/browser-zoom.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const context=await ownBrowser(chromium.launchPersistentContext(fileURLToPath(evidenceURL('provider-preview-profile')),{executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1',viewport:null})),page=await context.newPage()
page.setDefaultTimeout(15000)
const result={kind:'CSS PREVIEW ONLY on unmocked Keycloak26.8.2 DOM',realmThemeApplied:false,noAuthenticationSuccessClaim:true,windows:[],themes:[],errors:[],unexpectedConsole:[],expectedHTTP:[],resources:[],status:'RUNNING'}
let deliberateExpiredFlow=false
page.on('pageerror',e=>result.errors.push(e.name))
page.on('console',m=>{if(m.type()==='error'){const text=m.text().replace(/https?:\/\/\S+/g,'[URL]');if(/401|404/.test(text)||(deliberateExpiredFlow&&/400 \(Bad Request\)/.test(text)))result.expectedHTTP.push(text);else result.unexpectedConsole.push(text)}})
let styles=[],script,cdp,bounds,windowId
async function apply(){
 for(const url of styles)await page.addStyleTag({url})
 await page.addScriptTag({url:script});await page.evaluate(()=>document.fonts.ready)
}
const measure=()=>page.evaluate(()=>{
 const card=document.querySelector('.pf-v5-c-login__main'),brand=document.querySelector('#kc-header-wrapper'),title=document.querySelector('h1'),c=getComputedStyle(card),b=getComputedStyle(brand)
 return {inner:[innerWidth,innerHeight],outer:[outerWidth,outerHeight],dpr:devicePixelRatio,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,cardWidth:card.getBoundingClientRect().width,cardBackground:c.backgroundColor,cardShadow:c.boxShadow,brandFont:b.font,brandSpacing:b.letterSpacing,brandTransform:b.textTransform,heading:getComputedStyle(title).font,topBorder:getComputedStyle(document.querySelector('.pf-v5-c-login__main-header')).borderTop,background:getComputedStyle(document.body).backgroundImage,dark:document.documentElement.classList.contains('pf-v5-theme-dark'),controls:[...document.querySelectorAll('#kc-header-wrapper,.pf-v5-c-login__main,input:not([type=hidden]),button')].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}}),cssZoom:getComputedStyle(document.documentElement).zoom}
})
function validate(m){result.lastMeasurement=m;assert.equal(m.client,m.scroll);assert.ok(m.controls.every(r=>r.left>=0&&r.right<=m.client+1));assert.equal(m.cardBackground,'rgb(38, 41, 45)');assert.equal(m.dark,true);assert.match(m.brandFont,/29px.*RedHatText/);assert.match(m.heading,/28px.*RedHatDisplay/);assert.equal(m.brandSpacing,'3px');assert.equal(m.brandTransform,'uppercase');assert.match(m.topBorder,/4px solid rgb\(0, 102, 204\)/);assert.match(m.background,/keycloak-bg-darken/);if(m.client>=576)assert.equal(m.cardWidth,m.client>=1200?544:500)}
async function shot(name){
 const session=cdp??await context.newCDPSession(page)
 try{const m=await measure(),capture=await session.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false}),data=Buffer.from(capture.data,'base64');assert.ok(Math.abs(data.readUInt32BE(16)-m.inner[0]*m.dpr)<=3);await writeFile(evidenceURL(name),data)}finally{if(!cdp)await session.detach()}
}
try{
 await page.goto(origin);await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.locator('#username').waitFor()
 assert.equal(new URL(page.url()).origin,'http://localhost:8280')
 const parent=await page.locator('link[rel=stylesheet]').evaluateAll(nodes=>nodes.find(n=>new URL(n.href).pathname.includes('/login/'))?.href)
 const resource=new URL(parent),prefix=resource.pathname.match(/^(.*\/login\/)[^/]+\//)[1]+'screen-track/'
 styles=['css/auth.css','css/provider.css'].map(path=>resource.origin+prefix+path);script=resource.origin+prefix+'js/account-theme.js'
 for(const asset of [...styles,script,resource.origin+prefix+'assets/account/RedHatText-Regular.woff2',resource.origin+prefix+'assets/account/keycloak-bg-darken.svg']){
  const response=await context.request.get(asset);assert.equal(response.status(),200);result.resources.push({method:'GET',path:new URL(asset).pathname,status:response.status(),type:response.headers()['content-type']})
 }
 if(process.env.RECORDER_HEADLESS!=='1'){
  cdp=await context.newCDPSession(page);({windowId,bounds}=await cdp.send('Browser.getWindowForTarget'));await setNativeWindowBounds(cdp,windowId,{windowState:'normal',width:1366,height:1000})
 }else result.nativeWindows='NOT_RUN headless'
 // Stock reference dark class is an explicit visual measurement, not auth proof.
 await page.locator('html').evaluate(e=>e.classList.add('pf-v5-theme-dark'));await page.evaluate(()=>document.fonts.ready)
 result.stockDarkReference=await measure();validate(result.stockDarkReference);await shot('provider-stock-dark-before.png')
 const action=await page.locator('#kc-form-login').getAttribute('action')
 const fields=await page.locator('#kc-form-login input').evaluateAll(nodes=>nodes.map(n=>({id:n.id,type:n.type,name:n.name,autocomplete:n.autocomplete})))
 await apply();result.preview=await measure();validate(result.preview)
 for(const key of ['cardWidth','cardBackground','cardShadow','brandFont','brandSpacing','brandTransform','heading','topBorder'])assert.equal(result.preview[key],result.stockDarkReference[key],'Preserve stock reference '+key)
 assert.equal(await page.locator('#kc-form-login').getAttribute('action'),action);assert.deepEqual(await page.locator('#kc-form-login input').evaluateAll(nodes=>nodes.map(n=>({id:n.id,type:n.type,name:n.name,autocomplete:n.autocomplete}))),fields)
 result.inheritedFieldsAndActionUnchanged=true;await shot('provider-dark-after.png')
 if(cdp){
  for(const [name,next]of [['normal',{windowState:'normal',width:1366,height:1000}],['maximized',{windowState:'maximized'}],['resized',{windowState:'normal',width:820,height:800}]]){
   await setNativeWindowBounds(cdp,windowId,next);await page.waitForFunction(()=>Math.abs(innerWidth-outerWidth)<80);const m=await measure();validate(m);result.windows.push({name,...m})
  }
  await setNativeWindowBounds(cdp,windowId,{windowState:'normal',width:1280,height:900})
 }
 for(const theme of ['light','dark']){await page.emulateMedia({colorScheme:theme});await apply();const m=await measure();validate(m);result.themes.push({system:theme,...m});await shot('provider-system-'+theme+'.png')}
 await page.locator('#username').focus();await page.keyboard.press('Tab');assert.equal(await page.locator('#password').evaluate(e=>document.activeElement===e),true);result.keyboard=true
 if(cdp){const before=await measure();await atBrowserZoom(context,page,200,async()=>{const m=await measure();validate(m);assert.ok(Math.abs(m.dpr/before.dpr-2)<.01);assert.equal(m.cssZoom,'1');result.zoom200=m;await shot('provider-zoom200.png')},{edge:/msedge/i.test(browserExecutable)})}
 await page.locator('#username').fill('nonexistent-design-check-'+Date.now());await page.locator('#password').fill('invalid-design-check');await page.locator('#kc-login').click()
 await page.waitForFunction(()=>document.querySelector('[aria-invalid="true"]'));await page.locator('#username').fill('');await page.locator('#password').fill('');await apply();await shot('provider-invalid.png');result.invalidCredentialsPresentation=true
 deliberateExpiredFlow=true;await page.goto('http://localhost:8280/realms/screen-track/login-actions/authenticate?execution=expired-preview');await page.locator('h1').waitFor();await apply();await shot('provider-error.png');result.providerErrorPresentation=true
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.unexpectedConsole,[]);result.status='PASS_PREVIEW'
}catch(error){result.status='FAIL';result.failureClass=error.name;result.failureSummary=String(error.message).split('\n')[0].replace(/https?:\/\/\S+/g,'[URL]').slice(0,140)}
finally{if(cdp){await setNativeWindowBounds(cdp,windowId,bounds);await cdp.detach()}await context.close();await writeFile(evidenceURL('provider-design-preview.json'),JSON.stringify(result,null,2))}
if(result.status!=='PASS_PREVIEW')throw Error('Provider CSS preview failed; inspect sanitized result. No credential or provider URLs exported.')
