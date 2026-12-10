import {RecorderEngine} from '../../src/features/recorder/engine.ts'
import {RecorderService} from '../../src/features/recorder/service.ts'
import {activityTime} from '../../src/features/recorder/activityTime.ts'

export function deferred(){
 let resolve,reject
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no})
 return {promise,resolve,reject}
}
export function recording(overrides={}){
 return {id:crypto.randomUUID(),accountId:crypto.randomUUID(),workspaceId:crypto.randomUUID(),workspaceName:'Controlled recorder test',business:false,mode:'fast',quality:'standard',destination:'Controlled folder',createdAt:new Date().toISOString(),phase:'capturing',activeMs:0,lastWall:0,width:640,height:360,accepted:{fast:0,screenshots:0},missed:{fast:0,screenshots:0},pending:{fast:[],screenshots:[]},parts:{fast:[],screenshots:[]},finals:{},bytes:0,encodingMs:0,admitted:false,maxActiveMs:1800000,serverFinalized:false,...overrides}
}
export function recorderFixture(overrides={}){
 let raw=0,stops=0
 const record=recording(overrides),files=new Map(),service=new RecorderService(),destination={label:'Controlled folder',directory:null}
 const repo={async write(r,d,kind,bytes,purpose){const id=crypto.randomUUID();files.set(id,bytes.slice());return {id,artifact:kind,bytes:bytes.length,purpose}},async read(r,d,ref){return files.get(ref.id).slice()},async save(){}}
 const encoder={async batch(kind,frames){return Uint8Array.of(frames.length)},async concat(parts){return Uint8Array.of(parts.length)},close(){}}
 const track={readyState:'live',stop(){stops++;this.readyState='ended'}}
 service.state={...service.getSnapshot(),accountId:record.accountId,active:record,stream:{getTracks:()=>[track],getVideoTracks:()=>[track]}}
 service.encoder=encoder
 // Unrelated browser persistence is a boundary double; the methods under review are production methods.
 service.reload=async()=>{}
 const ports={repo,encoder,now:activityTime(()=>raw),encodingNow:()=>raw,frame:async()=>({bytes:Uint8Array.of(1,2,3),width:640,height:360}),stopSource:()=>service.stopSource(),changed:()=>service.publish()}
 const engine=new RecorderEngine(record,destination,ports)
 service.engine=engine;service.lastWall=Date.now();service.lastCheckpoint=performance.now()
 engine.start()
 return {service,engine,record,repo,encoder,ports,destination,now:n=>{raw=n},get raw(){return raw},get stopped(){return stops}}
}
