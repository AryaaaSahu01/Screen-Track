// Packaging evidence only: actual browser FFmpeg/CSP, synthetic tiny images.
// No fixture session, getDisplayMedia override, provider or recording claim.
import {browserExecutable,evidenceURL,origin,ownBrowser} from './support/browser-configuration.mjs'
import {createRequire} from 'node:module'
import {writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:true})),context=await browser.newContext(),page=await context.newPage()
const result={kind:'self-hosted FFmpeg packaging; synthetic input, not native capture',network:[],errors:[],external:[],outputs:[]}
page.on('pageerror',e=>result.errors.push(e.message));page.on('response',r=>{if(new URL(r.url()).origin===origin)result.network.push({method:r.request().method(),path:new URL(r.url()).pathname,status:r.status()})})
await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==origin){result.external.push(u.origin);return route.abort()}return route.continue()})
try{
 const response=await page.goto(origin);result.csp=response.headers()['content-security-policy']??null
 result.outputs=await page.evaluate(async()=>{
  const {FFmpeg}=await import('/recorder-assets/ffmpeg/index.js'),ff=new FFmpeg(),out=[]
  let timer
  try{
   await Promise.race([ff.load({classWorkerURL:location.origin+'/recorder-assets/ffmpeg/worker.js',coreURL:location.origin+'/recorder-assets/core/ffmpeg-core.js',wasmURL:location.origin+'/recorder-assets/core/ffmpeg-core.wasm'}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('WASM startup deadline')),120000)})]);clearTimeout(timer)
   const canvas=document.createElement('canvas');canvas.width=64;canvas.height=48;canvas.getContext('2d').fillRect(0,0,64,48)
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg'))
   for(let i=0;i<3;i++)await ff.writeFile('frame00'+i+'.jpg',new Uint8Array(await blob.arrayBuffer()))
   for(const mode of ['fast','screenshots']){
    const started=performance.now(),name=mode+'.mp4',frames=mode==='fast'?3:45
    const code=await ff.exec(['-framerate',mode==='fast'?'30':'2','-i','frame%03d.jpg','-vf','format=yuv420p'+(mode==='screenshots'?',tpad=stop_mode=clone:stop=1,fps=30':''),'-frames:v',String(frames),'-c:v','libx264','-preset','ultrafast','-r','30','-an','-movflags','+faststart',name],110000)
    if(code!==0)throw Error('Actual FFmpeg encode failed')
    const bytes=await ff.readFile(name),url=URL.createObjectURL(new Blob([bytes],{type:'video/mp4'})),video=document.createElement('video');video.muted=true;video.src=url;document.body.append(video)
    try{
     await new Promise((resolve,reject)=>{video.onloadedmetadata=resolve;video.onerror=()=>reject(Error('Encoded video unreadable'))})
     const duration=video.duration;await video.play();await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('Playback deadline')),10000);video.onended=()=>{clearTimeout(t);resolve()}})
     out.push({mode,accepted:3,frames,duration,bytes:bytes.length,elapsedMS:performance.now()-started,decodedFrames:video.getVideoPlaybackQuality().totalVideoFrames})
    }finally{video.pause();video.removeAttribute('src');video.load();video.remove();URL.revokeObjectURL(url);bytes.fill(0)}
   }
  }finally{clearTimeout(timer);ff.terminate()}
  return out
 })
 assert.equal(result.outputs[0].duration,.1);assert.equal(result.outputs[1].duration,1.5)
 assert.ok(result.outputs.every(o=>o.bytes>100&&o.decodedFrames>0));assert.deepEqual(result.external,[]);assert.deepEqual(result.errors,[])
 if(result.csp)assert.ok(result.csp.includes('wasm-unsafe-eval'))
 const head=await context.request.head(origin+'/recorder-assets/core/ffmpeg-core.wasm');assert.equal(head.status(),200);assert.equal(head.headers()['content-type'],'application/wasm')
 const notice=await context.request.get(origin+'/licenses/FFmpeg-core-GPL-2.0.txt');assert.equal(notice.status(),200)
 const ready=await context.request.get(origin+'/ready');assert.equal(ready.status(),200);assert.equal((await ready.json()).status,'ready')
 assert.equal((await head.body()).length,0)
 result.paths=[]
 for(const path of ['/recorder-assets/core/__not-present__.wasm','/api/v1/__not-present__',...(result.csp?['/assets/__not-present__.js','/src/main.tsx','/.env','/@vite/client','/__fixture/session','/api/__preview','/not-a-route']:[])]){
  const response=await context.request.get(origin+path);result.paths.push({method:'GET',path,status:response.status()});assert.equal(response.status(),404)
 }
 result.builtGoPolicy=!!result.csp;result.browser=await browser.version()
}finally{await writeFile(evidenceURL('packaging-assets.json'),JSON.stringify(result,null,2));await context.close();await browser.close()}
console.log(JSON.stringify({kind:result.kind,outputs:result.outputs,external:result.external,errors:result.errors}))
