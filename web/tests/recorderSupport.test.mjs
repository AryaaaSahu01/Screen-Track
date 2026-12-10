import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve,sep,basename} from 'node:path'
import {fork,spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {parseConfiguration,validateDatabaseURLs} from './support/run-recorder.mjs'
import {startApplication} from './support/application-server.mjs'

async function removeFixtureDirectory(directory){
 const root=resolve(tmpdir()),target=resolve(directory)
 if(!target.startsWith(root+sep)||!basename(target).startsWith('screen-track-'))throw Error('Refusing cleanup outside the task-owned temporary fixture directory')
 await rm(target,{recursive:true,force:true})
}

test('cooperative browser teardown channel does not keep a completed test process alive',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'screen-track-ipc-'))
 const child=fork(fileURLToPath(new URL('./support/browser-configuration.mjs',import.meta.url)),[],{silent:true,env:{...process.env,SCREEN_TRACK_BROWSER:'unused-explicit-test-path',RECORDER_EVIDENCE:dir}})
 let timer
 try{
  const code=await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Idle browser-test IPC prevents teardown')),1000)})])
  assert.equal(code,0)
 }finally{clearTimeout(timer);if(child.exitCode===null)child.kill();await removeFixtureDirectory(dir)}
})

test('teardown waits for a task-owned browser launch already in progress',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'screen-track-launch-'))
 const config=new URL('./support/browser-configuration.mjs',import.meta.url).href
 const code='const {ownBrowser}=await import('+JSON.stringify(config)+');ownBrowser(new Promise(resolve=>setTimeout(()=>resolve({close:async()=>process.send({closed:true})}),150)));process.send({registered:true})'
 const child=spawn(process.execPath,['--input-type=module','-e',code],{stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,SCREEN_TRACK_BROWSER:'unused-test-path',RECORDER_EVIDENCE:dir}})
 let closed=false,timer
 child.on('message',message=>{if(message.closed)closed=true;if(message.registered)child.send({type:'recorder-test-stop'})})
 try{
  const result=await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Pending launch teardown exceeded deadline')),1500)})])
  assert.equal(result,2);assert.equal(closed,true,'A pending browser launch must finish closing before its test exits')
 }finally{clearTimeout(timer);if(child.exitCode===null)child.kill();await removeFixtureDirectory(dir)}
})

test('browser launcher accepts explicit installed paths and bounded configurable ports',()=>{
 const c=parseConfiguration(['--suites','live,lease','--port','4313','--api-port','4319','--playwright','/installed/playwright','--browser','/installed/chrome','--timeout-seconds','300'],{})
 assert.equal(c.port,4313);assert.equal(c.apiPort,4319);assert.deepEqual(c.suites,['live','lease'])
 assert.equal(c.playwright,'/installed/playwright');assert.equal(c.browser,'/installed/chrome')
 for(const args of [['--port','0'],['--port','65536'],['--timeout-seconds','0'],['--suites','untrusted'],['--unknown']])assert.throws(()=>parseConfiguration(args,{}))
})
test('bridge refuses missing, shared, non-test or mixed-role database configuration without exposing DSNs',()=>{
 const valid={INTEGRATION_OWNER_DATABASE_URL:'postgres://screen_track_owner:secret@db:5432/screen_track_browser_test',INTEGRATION_APP_DATABASE_URL:'postgres://screen_track_app:secret@db:5432/screen_track_browser_test',INTEGRATION_WORKER_DATABASE_URL:'postgres://screen_track_media_worker:secret@db:5432/screen_track_browser_test'}
 assert.doesNotThrow(()=>validateDatabaseURLs(valid))
 for(const bad of [{},{...valid,INTEGRATION_APP_DATABASE_URL:valid.INTEGRATION_OWNER_DATABASE_URL},{...valid,INTEGRATION_APP_DATABASE_URL:valid.INTEGRATION_APP_DATABASE_URL.replace('_test','_real')},{...valid,INTEGRATION_WORKER_DATABASE_URL:valid.INTEGRATION_WORKER_DATABASE_URL.replace('browser_test','other_test')}])assert.throws(()=>validateDatabaseURLs(bad),error=>!error.message.includes('secret')&&!error.message.includes('postgres://'))
})
test('maintained static server serves actual built types, HEAD and bounded proxy failure; closes its own listener',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'screen-track-support-'))
 let app
 try{
  await writeFile(join(dir,'index.html'),'<main>fixture shell</main>');await writeFile(join(dir,'core.wasm'),Uint8Array.of(0,97,115,109))
  app=await startApplication({root:dir,port:0})
  let response=await fetch(app.origin+'/');assert.equal(response.status,200);assert.match(await response.text(),/fixture shell/)
  response=await fetch(app.origin+'/core.wasm',{method:'HEAD'});assert.match(response.headers.get('content-type'),/application\/wasm/);assert.equal((await response.arrayBuffer()).byteLength,0)
  response=await fetch(app.origin+'/api/v1/me');assert.equal(response.status,503)
  response=await fetch(app.origin+'/%2e%2e%2foutside');assert.equal(response.status,404)
 }finally{await app?.close();await removeFixtureDirectory(dir)}
 await assert.rejects(fetch(app.origin))
})

test('borrowed Vite URL is loopback-only and restricted to lifecycle verification',()=>{
 const base=['--suites','lifecycle','--app-url','http://127.0.0.1:5173']
 assert.equal(parseConfiguration(base).suites[0],'lifecycle')
 assert.throws(()=>parseConfiguration(['--suites','lifecycle','--app-url','https://example.com']))
 assert.throws(()=>parseConfiguration(['--suites','live','--app-url','http://127.0.0.1:5173']))
})
