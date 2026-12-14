import assert from 'node:assert/strict'
import {test} from 'node:test'
import {recorderFixture,deferred} from './support/recorder-fixture.mjs'
import {localRepository} from '../src/features/recorder/storage.ts'

test('new capture without a chosen folder cannot request screen permission or select browser storage',async t=>{
 const f=recorderFixture();f.service.engine=null;f.service.state.active=null
 const previous=globalThis.window;globalThis.window={isSecureContext:true}
 let asked=0;const old=Object.getOwnPropertyDescriptor(navigator,'mediaDevices')
 Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getDisplayMedia:async()=>{asked++;throw Error('must not ask')}}})
 try{await f.service.start({id:f.record.workspaceId,name:'Personal',kind:'personal'},'fast','standard');assert.equal(asked,0);assert.match(f.service.getSnapshot().error,/choose.*folder/i)}
 finally{globalThis.window=previous;if(old)Object.defineProperty(navigator,'mediaDevices',old);else delete navigator.mediaDevices}
})
test('resume checks permission without silently requesting a new folder grant',async t=>{
 const f=recorderFixture();f.engine.pause()
 const permission=t.mock.method(localRepository,'permission',async()=>{throw Error('Grant folder access explicitly')})
 await f.service.pauseResume()
 assert.equal(f.record.phase,'paused');assert.equal(permission.mock.calls[0].arguments[1],false)
})
test('a newly folder-required record cannot write into legacy browser-private storage',async()=>{
 const f=recorderFixture({requiresFolder:true})
 await assert.rejects(localRepository.save(f.record,{label:'Legacy',directory:null}),/folder/i)
})

test('folder picker duplicates are suppressed and an override never changes the default',async t=>{
 const f=recorderFixture(),gate=deferred(),directory={name:'Only this recording',queryPermission:async()=>'granted'}
 let calls=0;const previous=globalThis.window;globalThis.window={showDirectoryPicker:()=>{calls++;return gate.promise}}
 const defaults=t.mock.method(localRepository,'setDefault',async()=>{})
 try{const first=f.service.folder(true),second=f.service.folder(true);assert.equal(calls,1);gate.resolve(directory);await Promise.all([first,second]);assert.equal(defaults.mock.calls.length,0);assert.equal(f.service.getSnapshot().folderReady,true)
 f.service.useDefaultDestination();await Promise.resolve();assert.equal(f.service.getSnapshot().folderReady,false)}finally{globalThis.window=previous}
})
