import assert from 'node:assert/strict'
import {test} from 'node:test'
import {recorderFixture} from './support/recorder-fixture.mjs'
import {localRepository} from '../src/features/recorder/storage.ts'
test('one-recording browser destination does not change the saved default; reset is explicit',async t=>{
 const f=recorderFixture();f.service.state.destination=f.destination
 Object.defineProperty(navigator,'storage',{configurable:true,value:{persist:async()=>true}})
 const saved=t.mock.method(localRepository,'setDefault',async()=>{})
 try{
 await f.service.browserStorage(true)
 assert.equal(saved.mock.calls.length,0);assert.equal(f.service.getSnapshot().destination.label,'Controlled folder')
 assert.equal(f.service.getSnapshot().nextDestination.directory,null)
 f.service.useDefaultDestination();assert.equal(f.service.getSnapshot().nextDestination,null)
 await f.service.browserStorage();assert.equal(saved.mock.calls.length,1)
 }finally{delete navigator.storage}
})
test('cancelled source selection retains the one-recording destination and account change clears it',async t=>{
 const f=recorderFixture();f.service.engine=null;f.service.state.active=null
 f.service.state.nextDestination={label:'Just this recording',directory:null}
 globalThis.window={isSecureContext:true}
 const old=Object.getOwnPropertyDescriptor(navigator,'mediaDevices')
 Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getDisplayMedia:async()=>{throw new DOMException('Cancelled','NotAllowedError')}}})
 try{await f.service.start({id:f.record.workspaceId,name:'Personal',kind:'personal'},'fast','standard')
 assert.equal(f.service.getSnapshot().nextDestination.label,'Just this recording')
 f.service.observeSession({status:'signed_out',reason:'expired'});assert.equal(f.service.getSnapshot().nextDestination,null)
 }finally{delete globalThis.window;if(old)Object.defineProperty(navigator,'mediaDevices',old);else delete navigator.mediaDevices}
})

test('a confirmed logout removes the prior account destination from new setup',async()=>{
 const f=recorderFixture();f.service.state.destination={label:'Prior private folder',directory:{name:'Private'}}
 f.service.observeSession({status:'signed_out',reason:'expired'})
 assert.equal(f.service.getSnapshot().destination.directory,null)
 assert.match(f.service.getSnapshot().destination.label,/Browser-private/)
})
test('a one-recording folder override never writes the default destination',async t=>{
 const f=recorderFixture(),directory={name:'One recording only'}
 const previous=globalThis.window;globalThis.window={showDirectoryPicker:async()=>directory}
 const saved=t.mock.method(localRepository,'setDefault',async()=>{})
 try{await f.service.folder(true);assert.equal(saved.mock.calls.length,0);assert.equal(f.service.getSnapshot().nextDestination.directory,directory)
 await f.service.folder();assert.equal(saved.mock.calls.length,1)}
 finally{if(previous)globalThis.window=previous;else delete globalThis.window}
})
