import {parseArgs} from 'node:util'
import {spawn} from 'node:child_process'
import {access,mkdir,open} from 'node:fs/promises'
import {constants} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {startApplication} from './application-server.mjs'

const repo=fileURLToPath(new URL('../../../',import.meta.url))
const available=['folder','auth-design','account-provider','signup','pilot','assets','delivery','integration','lifecycle','management','zoom','shell','ui','browser','runtime','faults','restart','review','live','lease']
const roles={OWNER:'screen_track_owner',APP:'screen_track_app',WORKER:'screen_track_media_worker'}
const help='Usage: node web/tests/support/run-recorder.mjs --suites folder,auth-design,account-provider,signup,assets,integration,lifecycle,management,ui,shell,zoom,browser,review,faults,runtime,restart,live,lease --playwright <installed module directory> --browser <installed Chrome/Edge executable>\nOptions: --port 4313 --api-port 4319 --evidence <directory> --timeout-seconds 1200 --headless\nassets and pilot require --app-url <existing loopback app origin>. This borrows a server for signup UI/account-provider/lifecycle/assets/pilot only and never stops it. Real API suites integration/live/lease also require --go-image <existing native-probe image> --docker-network <existing PG network>, optional --module-volume <existing module cache> and explicit INTEGRATION_{OWNER,APP,WORKER}_DATABASE_URL for ONE isolated *_test database. Roles must be distinct. Provision a new empty test database yourself; this launcher never resets one.\nNo tool/package/browser downloads. Run npm ci and npm run build in web first. All test helpers are maintained source. Most suites use controlled streams/issuer. account-provider and pilot are separate real-provider journeys, not native permissions or completed MFA proof.'
export function parseConfiguration(args,env=process.env){
 const {values}=parseArgs({args,strict:true,allowPositionals:false,options:{help:{type:'boolean'},headless:{type:'boolean'},suites:{type:'string',default:'review,faults,runtime'},port:{type:'string',default:'4313'},'api-port':{type:'string',default:'4319'},playwright:{type:'string'},browser:{type:'string'},evidence:{type:'string'},'timeout-seconds':{type:'string',default:'1200'},'app-url':{type:'string'},'go-image':{type:'string'},'docker-network':{type:'string'},'module-volume':{type:'string'},docker:{type:'string',default:'docker'}}})
 const port=Number(values.port),apiPort=Number(values['api-port']),timeout=Number(values['timeout-seconds'])
 if(![port,apiPort].every(p=>Number.isInteger(p)&&p>=1024&&p<=65535)||port===apiPort)throw Error('Distinct unprivileged ports between 1024 and 65535 are required')
 if(!Number.isInteger(timeout)||timeout<1||timeout>3600)throw Error('timeout-seconds must be between 1 and 3600')
 const suites=values.suites.split(',')
 if(!values.help&&suites.some(s=>['account-provider','auth-design'].includes(s))&&!values['app-url'])throw Error('account-provider requires --app-url for the actual retained provider application')
 if(!suites.length||suites.some(s=>!available.includes(s)))throw Error('Unknown suite; choose '+available.join(','))
 if(!values.help&&suites.some(s=>['assets','pilot'].includes(s))&&!values['app-url'])throw Error('assets and pilot require --app-url pointing to the actual running loopback application')
 if(values['app-url']){const u=new URL(values['app-url']);if(u.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password||u.pathname!=='/'||u.search||u.hash||suites.some(s=>!['lifecycle','assets','pilot','signup','account-provider','auth-design'].includes(s)))throw Error('Only lifecycle, signup UI, packaging assets or real-provider pilot may borrow an explicit loopback app origin')}
 return {...values,port,apiPort,suites,timeout,playwright:values.playwright||env.PLAYWRIGHT_MODULE,browser:values.browser||env.SCREEN_TRACK_BROWSER||env.SCREEN_TRACK_CHROME,evidence:resolve(values.evidence||resolve(repo,'tmp/recorder-review/browser-'+Date.now()))}
}
export function validateDatabaseURLs(env){
 const parsed=[]
 for(const [role,user] of Object.entries(roles)){
  let u
  try{u=new URL(env['INTEGRATION_'+role+'_DATABASE_URL']);if(!['postgres:','postgresql:'].includes(u.protocol)||decodeURIComponent(u.username)!==user||!/^\/[a-zA-Z0-9_]+_test$/.test(u.pathname))throw Error()}
  catch{throw Error('All three explicit isolated *_test owner/app/worker connections with their restricted role names are required')}
  parsed.push(u)
 }
 if(parsed.some(u=>u.host!==parsed[0].host||u.pathname!==parsed[0].pathname))throw Error('All bridge connections must address the same isolated test database')
}
async function command(file,args,{env=process.env,log,timeout=30000,ipc=false}={}){
 const handle=log?await open(log,'wx'):null
 const child=spawn(file,args,{cwd:repo,env,shell:false,windowsHide:true,stdio:['ignore',handle?.fd??'inherit',handle?.fd??'inherit',...(ipc?['ipc']:[])]})
 let failure
 child.once('error',error=>{failure=error})
 const done=new Promise(resolve=>child.once('close',code=>resolve(code)))
 const timer=setTimeout(()=>void stop(),timeout)
 async function stop(){
  clearTimeout(timer)
  if(child.exitCode!==null||child.signalCode!==null)return
  if(child.connected)child.send({type:'recorder-test-stop'},()=>{})
  else child.kill('SIGTERM')
  await Promise.race([done,new Promise(resolve=>setTimeout(resolve,10000))])
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
 }
 done.then(()=>{clearTimeout(timer);void handle?.close()})
 return {child,done,stop,async requireSuccess(){const code=await done;if(failure||code!==0)throw Error('Test command failed ('+(failure?.code??code)+'). Inspect the evidence log. No credentials are printed by the launcher.')}}
}
async function ready(url,processHandle){
 const deadline=Date.now()+180000
 while(Date.now()<deadline){
  if(processHandle.child.exitCode!==null||processHandle.child.signalCode!==null)throw Error('Bridge exited before readiness; inspect bridge.log')
  try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}
  await new Promise(resolve=>setTimeout(resolve,250))
 }
 throw Error('Bridge readiness exceeded 180 seconds')
}
export async function main(args=process.argv.slice(2)){
 const c=parseConfiguration(args)
 if(c.help){console.log(help);return}
 if(!c.playwright||!c.browser)throw Error('Explicit installed Playwright module and Chrome/Edge executable are required; use --help')
 await access(c.browser,constants.F_OK)
 const require=createRequire(import.meta.url)
 if(!require(c.playwright).chromium)throw Error('The configured installed Playwright module must provide chromium')
 await access(resolve(repo,'web/dist/index.html'));await access(resolve(repo,'web/dist/recorder-assets/core/ffmpeg-core.wasm'))
 const real=c.suites.some(s=>['delivery','integration','live','lease'].includes(s))
 if(real){validateDatabaseURLs(process.env);if(!c['go-image']||!c['docker-network'])throw Error('Real API suites require an existing native-probe --go-image and --docker-network; no image is pulled')}
 await mkdir(c.evidence,{recursive:true})
 let bridge,application,current,stopping=false
 const container='screen-track-browser-'+crypto.randomUUID()+'-test'
 async function cleanup(){
  if(stopping)return;stopping=true
  await current?.stop()
  if(application&&bridge){try{await fetch(application.origin+'/__fixture/done',{method:'POST',signal:AbortSignal.timeout(5000)})}catch{}}
  await application?.close()
  if(bridge){
   await Promise.race([bridge.done,new Promise(resolve=>setTimeout(resolve,10000))])
   if(bridge.child.exitCode===null){const end=await command(c.docker,['stop','--time','10',container],{timeout:20000});await end.done}
   await bridge.stop()
  }
 }
 const interrupt=()=>void cleanup().finally(()=>{process.exitCode=2})
 process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt)
 try{
  if(real){
   const argv=['run','--rm','--pull=never','--name',container,'--network',c['docker-network'],'--user','65532:65532','--cap-drop=ALL','--security-opt=no-new-privileges','--ipc=private','--shm-size=64m','--publish','127.0.0.1:'+c.apiPort+':'+c.apiPort,'--mount','type=bind,source='+resolve(repo,'server')+',target=/src,readonly','--workdir','/src']
   if(c['module-volume'])argv.push('--mount','type=volume,source='+c['module-volume']+',target=/go/pkg/mod,readonly')
   for(const role of Object.keys(roles))argv.push('--env','INTEGRATION_'+role+'_DATABASE_URL')
   for(const value of ['RECORDER_BROWSER_BRIDGE=1','RECORDER_BROWSER_LISTEN=0.0.0.0:'+c.apiPort,'RECORDER_BROWSER_TIMEOUT='+c.timeout,'GOCACHE=/tmp/go-cache','GOFLAGS=-buildvcs=false -p=1','GOTOOLCHAIN=local','GOPROXY=https://proxy.golang.org'])argv.push('--env',value)
   argv.push(c['go-image'],'go','test','-race','-tags=recorder_browser','-count=1','-v','./internal/httpapi','-run','^TestRecorderBrowserBridge$','-timeout',String(c.timeout+180)+'s')
   bridge=await command(c.docker,argv,{log:resolve(c.evidence,'bridge.log'),timeout:(c.timeout+240)*1000})
   await ready('http://127.0.0.1:'+c.apiPort+'/__fixture/ready',bridge)
  }
  if(c['app-url']){if(!(await fetch(c['app-url'],{signal:AbortSignal.timeout(5000)})).ok)throw Error('Existing Vite application unavailable');application={origin:new URL(c['app-url']).origin,close:async()=>{}}}
  else application=await startApplication({root:resolve(repo,'web/dist'),port:c.port,api:real?'http://127.0.0.1:'+c.apiPort:undefined})
  const childEnv={...process.env,PLAYWRIGHT_MODULE:c.playwright,SCREEN_TRACK_BROWSER:c.browser,RECORDER_ORIGIN:application.origin,RECORDER_EVIDENCE:c.evidence,RECORDER_HEADLESS:c.headless?'1':'0',RECORDER_APP_MODE:c['app-url']?'dev':'dist'}
  for(const name of Object.keys(childEnv))if(name.startsWith('INTEGRATION_')||name.includes('PASSWORD'))delete childEnv[name]
  const deadline=Date.now()+c.timeout*1000
  for(const suite of c.suites){
   const remaining=deadline-Date.now();if(remaining<=0||stopping)throw Error('Browser run deadline or cancellation reached')
   console.log('Running '+suite+' with the built app; evidence: '+c.evidence)
   current=await command(process.execPath,[resolve(repo,'web/tests/recorder.'+suite+'.mjs')],{env:childEnv,log:resolve(c.evidence,suite+'.log'),timeout:remaining,ipc:true})
   await current.requireSuccess();current=null
  }
 }finally{
  await cleanup();process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt)
 }
 if(bridge)await bridge.requireSuccess()
 console.log('All requested browser suites passed with their declared evidence provenance; task-owned listener, browser contexts and bridge stopped.')
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1})
