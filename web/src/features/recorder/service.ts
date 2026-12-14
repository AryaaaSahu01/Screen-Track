import {RecorderEngine} from './engine.ts'
import {activityTime} from './activityTime.ts'
import {LocalEncoder} from './encoder.ts'
import {localRepository,chooseFolder} from './storage.ts'
import {basePath,enrollIdentity,mediaTransport,readCiphertext,leaseRemaining} from './transport.ts'
import {CompanyDelivery} from './delivery.ts'
import type {Capture,ServerEncryption} from './transport.ts'
import {openArtifact,signerId} from './crypto.ts'
import type {Bytes,Kind} from './crypto.ts'
import {LIMITS} from './types.ts'
import type {Destination,LocalRecording} from './types.ts'
import type {RecordingMode} from './core/samplePlan.ts'
import type {SessionState} from '../session/session.ts'
import type {Workspace} from '../../lib/api.ts'
import {requestDisplayCapture,stopDisplayCapture,captureErrorMessage} from '../../lib/displayCapture.ts'
type Entry={record:LocalRecording;destination:Destination}
export type PlaybackEntry={record:Pick<LocalRecording,'accountId'|'workspaceId'|'workspaceName'|'id'> & {finals?:LocalRecording['finals']};destination?:Destination}
type State={accountId:string|null;active:LocalRecording|null;stream:MediaStream|null;records:Entry[];recordsStatus:'idle'|'loading'|'ready'|'error';nextDestination:Destination|null;destination:Destination;folderReady:boolean;choosing:boolean;preparing:boolean;busy:boolean;enrolled:boolean;canCancel:boolean;error:string|null;playbackLoading:boolean;playback:{url:string;label:string;recordingId:string;workspaceId:string}|null}
export class RecorderService{
 private state:State={accountId:null,active:null,stream:null,records:[],recordsStatus:'idle',nextDestination:null,destination:{label:'Choose a save folder',directory:null},folderReady:false,choosing:false,preparing:false,busy:false,enrolled:false,canCancel:false,error:null,playbackLoading:false,playback:null}
 private listeners=new Set<()=>void>()
 private expirationListeners=new Set<()=>void>()
 private engine:RecorderEngine|null=null
 private processing:RecorderEngine|null=null
 private encoder=new LocalEncoder()
 private retiring:Promise<void>=Promise.resolve()
 private video:HTMLVideoElement|null=null
 private timer:ReturnType<typeof setInterval>|undefined
 private requests=new AbortController()
 private playbackRequest:AbortController|null=null
 private identityVersion=0
 private controlVersion=0
 private connected=false
 private renewing=false
 private splitting=false
 private leaseDeadline=0
 private nextRenew=0
 private lastWall=0
 private lastCheckpoint=0
 private releaseLock:{id:symbol;release:()=>void}|null=null
 private accountLoading:Promise<void>|null=null
 private delivery=new CompanyDelivery({
  list:account=>localRepository.deliveries(account),entry:(account,id)=>localRepository.entry(account,id),update:(account,id,change)=>localRepository.updateDelivery(account,id,change),identity:account=>localRepository.identity(account),
  prepare:async(entry,kind)=>{await localRepository.permission(entry.destination,false);const output=entry.record.finals[kind];if(!output||output.file.purpose!=='final')throw Error('The final artifact is not committed locally.');const plain=await localRepository.read(entry.record,entry.destination,output.file);plain.fill(0);return localRepository.sealed(entry.record,entry.destination,output.file)},
  transport:signal=>this.api(signal),lock:async(name,work)=>{if(!navigator.locks?.request)throw Error('This browser cannot coordinate company uploads across tabs. Your recording stays local.');await navigator.locks.request(name,{ifAvailable:true},async lock=>{if(lock)await work()})},
  changed:()=>{void this.reload()},serverChanged:()=>{if(typeof window!=='undefined')window.dispatchEvent(new Event('screen-track-recordings-changed'))},
 })
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener)}}
 getSnapshot=()=>this.state
 onExpired=(listener:()=>void)=>{this.expirationListeners.add(listener);return()=>{this.expirationListeners.delete(listener)}}
 private expired(signal:AbortSignal){
  if(signal.aborted)return
  if(this.expirationListeners.size)this.expirationListeners.forEach(listener=>listener())
  else this.observeSession({status:'signed_out',reason:'expired'})
 }
 private api(signal=this.requests.signal){return mediaTransport(signal,()=>this.expired(signal))}
 private publish(update:Partial<State>={}){
  const active=update.active!==undefined?update.active:this.engine?.record??this.processing?.record??this.state.active
  this.state={...this.state,...update,active:active?.accountId===this.state.accountId?{...active}:null}
  this.listeners.forEach(l=>l())
 }
 observeSession(session:SessionState){
  this.connected=session.status==='signed_in'
  this.delivery.session(this.state.accountId,this.connected)
  if(session.status==='signed_in'){
   if(this.state.accountId===session.user.id)return
   const account=session.user.id,version=++this.identityVersion
   this.retireIdentity();this.state={...this.state,accountId:account,active:null,stream:null,records:[],recordsStatus:'loading',nextDestination:null,destination:{label:'Choose a save folder',directory:null},folderReady:false,enrolled:false,error:null,busy:false,choosing:false,preparing:false};this.publish()
   const signal=this.requests.signal
   this.accountLoading=(async()=>{
    const keys=await localRepository.identity(account)
    const [records,destination]=await Promise.all([localRepository.list(account),localRepository.defaultDestination(account)])
    if(version===this.identityVersion){
     let folderReady=false
     if(destination.directory)try{await localRepository.permission(destination,false);folderReady=true}catch{/* explicit grant is required */}
     if(version!==this.identityVersion)return
     this.publish({records,destination,folderReady,recordsStatus:'ready'});this.delivery.session(account,true)
     const id=await signerId(keys)
     if(version!==this.identityVersion)return
     void this.api(signal).request<{items:{key_id:string;revoked_at:string|null}[]}>('/api/v1/me/signing-keys').then(list=>{if(version===this.identityVersion)this.publish({enrolled:Array.isArray(list.items)&&list.items.some(k=>k.key_id===id&&!k.revoked_at)})}).catch(()=>{})
    }
   })().catch(error=>{if(version===this.identityVersion){this.publish({recordsStatus:'error'});this.fail(error)}})
  }else if(session.status==='signed_out'){
   ++this.identityVersion;this.retireIdentity();this.state={...this.state,accountId:null,active:null,stream:null,records:[],recordsStatus:'loading',nextDestination:null,destination:{label:'Choose a save folder',directory:null},folderReady:false,enrolled:false,error:null,busy:false,choosing:false,preparing:false};this.publish()
  }
 }
 private retireIdentity(){
  this.delivery.session(null,false)
  this.requests.abort();this.requests=new AbortController();this.closePlayback()
  const engine=this.engine??this.processing,token=this.releaseLock?.id
  this.processing?.cancel();this.engine=null;this.processing=null
  if(engine){clearInterval(this.timer);this.retiring=engine.stop().catch(()=>{}).finally(()=>{if(token)this.unlock(token)})}
  else {this.encoder.close();if(token)this.unlock(token)}
  this.stopSource();this.state.active=null
 }
 private fail(error:unknown){this.publish({error:error instanceof Error?error.message:'The recording could not be completed. Committed encrypted files are retained.',busy:false,choosing:false,preparing:false})}
 clearError(){this.publish({error:null})}
 useDefaultDestination(){this.publish({nextDestination:null,folderReady:false,error:null});void this.checkFolder()}
 private async checkFolder(){
  const account=this.state.accountId,destination=this.state.nextDestination??this.state.destination
  let folderReady=false
  if(destination.directory)try{await localRepository.permission(destination,false);folderReady=true}catch{/* never prompt from background work */}
  if(account===this.state.accountId&&destination===(this.state.nextDestination??this.state.destination))this.publish({folderReady})
 }
 async grantFolder(){
  const account=this.state.accountId,version=this.identityVersion,destination=this.engine?.destination??this.state.nextDestination??this.state.destination
  if(!account||!destination.directory){this.fail(Error('Choose a save folder first.'));return}
  try{await localRepository.permission(destination,true);if(version===this.identityVersion){this.publish({error:null});await this.checkFolder()}}
  catch(error){if(version===this.identityVersion){this.publish({folderReady:false});this.fail(error)}}
 }
 async folder(once=false){
  const account=this.state.accountId,version=this.identityVersion
  if(!account||this.state.choosing)return
  this.publish({choosing:true})
  try{
   const destination=await chooseFolder()
   if(version!==this.identityVersion)return
   await localRepository.permission(destination,false)
   if(version!==this.identityVersion)return
   if(!once)await localRepository.setDefault(account,destination)
   if(version===this.identityVersion){this.publish(once?{nextDestination:destination,folderReady:false,error:null}:{destination,folderReady:false,error:null});await this.checkFolder()}
  }catch(error){if(version===this.identityVersion&&!(error instanceof DOMException&&error.name==='AbortError'))this.fail(error)}
  finally{if(version===this.identityVersion)this.publish({choosing:false})}
 }
 async browserStorage(){this.fail(Error('Choose a save folder for new recordings. Existing browser-private recordings remain available.'))}
 async enableUploads(){
  const account=this.state.accountId,version=this.identityVersion,signal=this.requests.signal
  if(!account||!this.connected||this.state.busy)return
  this.publish({busy:true,error:null})
  try{
   const keys=await localRepository.identity(account),id=await signerId(keys),request=await this.enrollmentRequest(account,id)
   if(signal.aborted||version!==this.identityVersion)return
   await enrollIdentity(account,keys,this.api(signal),request,()=>localRepository.enrollmentRequest(account,id,true))
   if(version===this.identityVersion)this.publish({enrolled:true,busy:false})
  }catch(error){if(version===this.identityVersion)this.fail(error)}
 }
 private async enrollmentRequest(account:string,id:string){
  // Stable per-device public enrollment request, stored outside private browser localStorage.
  return localRepository.enrollmentRequest(account,id)
 }
 private async lock(){
  if(!navigator.locks)throw Error('This browser cannot safely coordinate recording tabs.')
  const token=Symbol('capture lock')
  let acquired!:(ok:boolean)=>void
  const ready=new Promise<boolean>(resolve=>{acquired=resolve})
  void navigator.locks.request('screen-track-capture',{ifAvailable:true},async lock=>{
   if(!lock){acquired(false);return}
   await new Promise<void>(resolve=>{this.releaseLock={id:token,release:resolve};acquired(true)})
  }).catch(()=>acquired(false))
  if(!await ready)throw Error('Another Screen-Track tab is recording. Stop it before starting here.')
  return token
 }
 private unlock(token?:symbol){if(token&&this.releaseLock?.id!==token)return;this.releaseLock?.release();this.releaseLock=null}
 async start(workspace:Pick<Workspace,'id'|'name'|'kind'>,mode:RecordingMode,quality:'standard'|'high',existing?:Entry){
  if(this.engine||this.state.choosing||this.state.busy||!this.state.accountId)return
  const account=this.state.accountId,version=this.identityVersion,signal=this.requests.signal
  const guard=()=>{if(signal.aborted||version!==this.identityVersion||this.state.accountId!==account)throw new DOMException('Account context changed','AbortError')}
  const destination=existing?.destination??this.state.nextDestination??this.state.destination
  if((!existing||existing.record.requiresFolder)&&!destination.directory){this.fail(Error('Choose a save folder before starting a recording.'));return}
  this.publish({choosing:true,preparing:false,error:null})
  let stream:MediaStream|null=null,lockToken:symbol|undefined
  const stopPreparing=()=>stopDisplayCapture(stream)
  signal.addEventListener('abort',stopPreparing,{once:true})
  try{
   // Permission renewal is a separate explicit action, never an implicit prompt.
   await localRepository.permission(destination,false);guard()
   stream=await requestDisplayCapture();guard();this.publish({preparing:true})
   await this.accountLoading;guard()
   await this.retiring;guard()
   lockToken=await this.lock();guard()
   await localRepository.permission(destination,false);guard()
   await localRepository.space(1024*1024);guard()
   await this.encoder.ready();guard()
   let r:LocalRecording
   if(existing){
    r=structuredClone(existing.record)
    if(r.accountId!==account)throw Error('This recording belongs to another account.')
    if(r.phase==='saved'||Object.keys(r.finals).length)throw Error('A finalized recording cannot resume capture. Start fresh.')
    if(r.business&&r.admitted){
     if(Date.now()>=Date.parse(r.leaseUntil??'')-1000||r.serverFinalized){
      const previous=this.makeEngine(r,destination,true);this.processing=previous
      await previous.stop(true)
      if(this.processing===previous)this.processing=null
      guard();await this.finishServer(r,destination,signal).catch(()=>{});guard()
      r=this.newRecord(account,{id:r.workspaceId,name:r.workspaceName,kind:'business'},r.mode,r.quality,destination)
      r.error='Previous lease ended. This new local recording is pending company admission.'
     }else{
      guard()
      const capture=await this.api(signal).request<Capture>(basePath(r)+'/capture','PUT',{capture_id:r.captureId,mode:r.mode,max_active_ms:r.maxActiveMs})
      guard();this.setLease(r,capture)
     }
    }else if(r.business&&r.captureId){
     guard()
     const capture=await this.api(signal).request<Capture>(basePath(r)+'/capture','PUT',{capture_id:r.captureId,mode:r.mode,max_active_ms:r.maxActiveMs})
     guard();this.setLease(r,capture);r.admitted=true
    }
   }else{
    r=this.newRecord(account,workspace,mode,quality,destination)
    if(r.business){
     if(!this.state.enrolled)throw Error('Confirm identity and enable encrypted uploads for this device before starting a company recording.')
     r.captureId=crypto.randomUUID()
     await localRepository.save(r,destination);guard()
     const capture=await this.api(signal).request<Capture>(basePath(r)+'/capture','PUT',{capture_id:r.captureId,mode:r.mode,max_active_ms:r.maxActiveMs})
     guard();this.setLease(r,capture);r.admitted=true
    }
   }
   guard();await localRepository.save(r,destination);guard()
   await this.attach(stream,r,destination);stream=null
   if(!existing){this.publish({nextDestination:null,folderReady:false});void this.checkFolder()}
  }catch(error){
   stopDisplayCapture(stream)
   if(lockToken&&this.releaseLock?.id===lockToken)this.encoder.close()
   if(lockToken)this.unlock(lockToken)
   if(version===this.identityVersion){this.fail(error instanceof DOMException?Error(captureErrorMessage(error)):error);await this.reload()}
  }finally{
   signal.removeEventListener('abort',stopPreparing)
   if(version===this.identityVersion)this.publish({choosing:false,preparing:false})
  }
 }
 private newRecord(account:string,w:Pick<Workspace,'id'|'name'|'kind'>,mode:RecordingMode,quality:'standard'|'high',destination:Destination):LocalRecording{
  return {id:crypto.randomUUID(),accountId:account,workspaceId:w.id,workspaceName:w.name,business:w.kind==='business',mode,quality,destination:destination.label,requiresFolder:true,createdAt:new Date().toISOString(),phase:'capturing',activeMs:0,lastWall:Date.now(),width:0,height:0,accepted:{fast:0,screenshots:0},missed:{fast:0,screenshots:0},pending:{fast:[],screenshots:[]},parts:{fast:[],screenshots:[]},finals:{},bytes:0,encodingMs:0,admitted:false,maxActiveMs:LIMITS.maxActiveMs,serverFinalized:false}
 }
 private setLease(r:LocalRecording,capture:Capture){
  if(capture.capture_id!==r.captureId||capture.recording.id!==r.id||capture.recording.account_id!==r.accountId||capture.recording.workspace_id!==r.workspaceId||!Number.isSafeInteger(capture.max_active_ms)||capture.max_active_ms<=0||capture.max_active_ms>LIMITS.maxActiveMs||!Number.isFinite(Date.parse(capture.lease_until)))throw Error('The server capture response did not match this recording.')
  r.leaseUntil=capture.lease_until;r.reservedUntil=capture.reserved_until;r.maxActiveMs=capture.max_active_ms
  const remaining=leaseRemaining(capture)
  if(!remaining)throw Error('The capture lease expired before its acknowledgement. Keep saved data and retry.')
  r.leaseLocalDeadline=Date.now()+remaining
  this.leaseDeadline=performance.now()+remaining
  this.nextRenew=performance.now()+Math.max(500,Math.min(10000,(this.leaseDeadline-performance.now())/3))
 }
 private async attach(stream:MediaStream,r:LocalRecording,destination:Destination){
  if(stream.getVideoTracks()[0]?.readyState!=='live')throw Error('The selected source ended before capture was ready.')
  const video=document.createElement('video');video.muted=true;video.playsInline=true;video.srcObject=stream
  this.video=video;this.state.stream=stream
  await video.play()
  if(r.accountId!==this.state.accountId||stream.getVideoTracks()[0]?.readyState!=='live'){
   stopDisplayCapture(stream);video.pause();video.srcObject=null
   if(this.video===video)this.video=null
   if(this.state.stream===stream)this.state.stream=null
   throw Error('The account or selected source changed before capture was ready.')
  }
  this.engine=this.makeEngine(r,destination)
  stream.getVideoTracks()[0].addEventListener('ended',()=>void this.stop(),{once:true})
  this.engine.start();this.lastWall=Date.now();this.lastCheckpoint=performance.now()
  this.publish({stream,active:r,choosing:false,preparing:false})
  this.timer=setInterval(()=>void this.tick(),100)
  void this.engine.tick()
 }
 private makeEngine(r:LocalRecording,destination:Destination,keepEncoder=false){
  return new RecorderEngine(r,destination,{repo:localRepository,encoder:{batch:(...args)=>this.encoder.batch(...args),concat:parts=>this.encoder.concat(parts),close:()=>{if(!keepEncoder&&!this.splitting)this.encoder.close()}},now:activityTime(),encodingNow:()=>performance.now(),frame:()=>this.frame(r),stopSource:()=>this.stopSource(),changed:()=>this.publish()})
 }
 private async frame(r:LocalRecording){
  const v=this.video
  if(!v||v.readyState<2||!v.videoWidth||!v.videoHeight)throw Error('The selected screen is not ready. Resume once the source is available.')
  const max=r.quality==='high'?[1920,1080]:[1280,720],scale=Math.min(1,max[0]/v.videoWidth,max[1]/v.videoHeight)
  const width=Math.max(2,Math.floor(v.videoWidth*scale/2)*2),height=Math.max(2,Math.floor(v.videoHeight*scale/2)*2)
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height
  canvas.getContext('2d')!.drawImage(v,0,0,width,height)
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('The browser could not capture this frame.')),'image/jpeg',r.quality==='high'?.92:.85))
  canvas.width=0;canvas.height=0
  return {bytes:new Uint8Array(await blob.arrayBuffer()),width,height}
 }
 private stopSource(){
  stopDisplayCapture(this.state.stream);if(this.video){this.video.pause();this.video.srcObject=null;this.video=null}this.state.stream=null
 }
 private async tick(){
  const engine=this.engine;if(!engine||this.splitting)return
  const r=engine.record,wall=Date.now()
  const gap=wall-this.lastWall;this.lastWall=wall
  if(r.business&&r.admitted&&(wall>=(r.leaseLocalDeadline??Date.parse(r.leaseUntil??'')-1000)||performance.now()>=this.leaseDeadline)){await this.split();return}
  if(gap>5000&&r.phase==='capturing'){engine.pause();r.error='Capture paused after a device or tab interruption. No samples were invented. Review saved progress before resuming.';this.publish()}
  await engine.tick()
  if(this.engine!==engine)return
  if(performance.now()-this.lastCheckpoint>3000){this.lastCheckpoint=performance.now();void engine.checkpoint().catch(error=>{engine.pause();this.fail(error)})}
  if(r.business&&r.admitted&&this.connected&&!this.renewing&&performance.now()>=this.nextRenew){
   this.renewing=true;this.nextRenew=performance.now()+2000
   try{const c=await this.api(this.requests.signal).request<Capture>(basePath(r)+'/capture/renew','POST',{capture_id:r.captureId});if(this.engine===engine){this.setLease(r,c);await engine.checkpoint()}}
   catch(error){if(this.engine===engine){r.error=error instanceof Error?error.message:'Connection lost. The existing lease still governs capture.';this.publish()}}
   finally{this.renewing=false}
  }
 }
 async pauseResume(){
  const engine=this.engine;if(!engine||!['capturing','paused'].includes(engine.record.phase))return
  const version=++this.controlVersion
  // Pause the clock synchronously; a failed checkpoint must never restart it.
  const pausing=engine.record.phase==='capturing'
  if(pausing)engine.pause()
  try{
   if(!pausing){
    await localRepository.permission(engine.destination,false)
    await engine.checkpoint()
    if(this.engine!==engine||version!==this.controlVersion||engine.record.phase!=='paused')return
    engine.resume()
   }
   await engine.checkpoint()
  }catch(error){
   if(this.engine!==engine||version!==this.controlVersion)return
   engine.pause();engine.record.error='Capture is paused. The checkpoint was not saved: '+(error instanceof Error?error.message:'restore local storage before resuming.')
   this.fail(error)
  }
 }
 cancelProcessing(){if(this.state.canCancel)(this.engine??this.processing)?.cancel()}
 async stop(){
  const engine=this.engine;if(!engine||this.splitting)return
  ++this.controlVersion;this.closePlayback()
  clearInterval(this.timer);this.publish({busy:true,canCancel:true})
  try{await engine.stop();await this.finishServer(engine.record,engine.destination)}
  catch(error){engine.record.phase='attention';engine.record.error=error instanceof Error?error.message:'Finalization failed.';this.fail(error)}
  finally{
   if(this.engine===engine){this.engine=null;this.state.active=null;this.unlock();this.publish({busy:false,canCancel:false,active:null,stream:null});await this.reload()}
  }
 }
 private async split(){
  const old=this.engine;if(!old||this.splitting)return
  this.splitting=true;clearInterval(this.timer)
  const stream=this.state.stream,oldVideo=this.video,version=this.identityVersion
  this.publish({busy:true})
  // Finalization preserves encrypted data. New local identity never reuses server admission.
  try{
   await old.stop(true)
   this.engine=null
   if(oldVideo){oldVideo.pause();oldVideo.srcObject=null}
   if(version!==this.identityVersion){stopDisplayCapture(stream);return}
   if(stream){
    const r=this.newRecord(old.record.accountId,{id:old.record.workspaceId,name:old.record.workspaceName,kind:'business'},old.record.mode,old.record.quality,old.destination)
    r.error='Company lease expired. This distinct recording stays local. After Stop and local save, Upload can request a new stopped admission.'
    await localRepository.save(r,old.destination)
    if(version!==this.identityVersion){stopDisplayCapture(stream);return}
    this.video=oldVideo;await this.attach(stream,r,old.destination)
   }
   await this.finishServer(old.record,old.destination).catch(()=>{})
   await this.reload()
  }catch(error){stopDisplayCapture(stream);this.unlock();this.fail(error)}finally{this.splitting=false;this.publish({busy:false})}
 }
 private async finishServer(r:LocalRecording,d:Destination,signal=this.requests.signal){
  if(signal.aborted||r.accountId!==this.state.accountId)return
  await this.delivery.finalize({record:r,destination:d})
 }
 async reload(){
  const account=this.state.accountId,version=this.identityVersion;if(!account)return
  this.publish({recordsStatus:'loading'})
  try{const records=await localRepository.list(account);if(version===this.identityVersion)this.publish({records,recordsStatus:'ready'})}catch(error){if(version===this.identityVersion){this.publish({recordsStatus:'error'});this.fail(error)}}
 }
 async finishLocal(entry:Entry){
  if(this.engine||this.state.busy||entry.record.accountId!==this.state.accountId)return
  const version=this.identityVersion,signal=this.requests.signal,engine=this.makeEngine(entry.record,entry.destination)
  this.publish({busy:true,error:null})
  try{
   await this.retiring
   if(signal.aborted||version!==this.identityVersion)return
   await localRepository.permission(entry.destination,true)
   if(signal.aborted||version!==this.identityVersion)return
   this.processing=engine;this.publish({active:entry.record,canCancel:true})
   await engine.stop()
   if(signal.aborted||version!==this.identityVersion)return
   await this.finishServer(entry.record,entry.destination,signal)
  }catch(error){if(version===this.identityVersion)this.fail(error)}
  finally{
   if(this.processing===engine)this.processing=null
   if(version===this.identityVersion){this.publish({busy:false,canCancel:false,active:null});await this.reload()}
  }
 }
 async upload(entry:Entry,kind:Kind){
  if(entry.record.accountId!==this.state.accountId)return
  const version=this.identityVersion,signal=this.requests.signal
  const current=()=>version===this.identityVersion&&!signal.aborted&&entry.record.accountId===this.state.accountId
  try{
   await localRepository.permission(entry.destination,true)
   if(!current())return
   const fresh=await localRepository.entry(entry.record.accountId,entry.record.id)
   if(!current())return
   if(!fresh)throw Error('The encrypted recording is not committed in local recovery storage.')
   await this.delivery.enqueue(fresh,kind)
   if(current())await this.reload()
  }catch(error){if(current())this.fail(error)}
 }
 async playback(entry:PlaybackEntry,kind:Kind,server=false){
  const account=this.state.accountId,version=this.identityVersion
  if(entry.record.accountId!==account||this.state.busy)return
  this.closePlayback()
  const controller=new AbortController(),sessionSignal=this.requests.signal
  const abort=()=>controller.abort(sessionSignal.reason)
  sessionSignal.addEventListener('abort',abort,{once:true});this.playbackRequest=controller
  const timeout=setTimeout(()=>controller.abort(new DOMException('Playback preparation timed out. Your local recording is retained.','TimeoutError')),60000)
  this.publish({playbackLoading:true,error:null})
  let bytes:Bytes|undefined
  try{
   if(server){
    const path=basePath(entry.record)+'/media/'+kind,transport=this.api(controller.signal)
    const result=await transport.request<ServerEncryption>(path+'/encryption')
    if(result.verification!=='ciphertext_signature'||result.state!=='ready')throw Error('Server ciphertext is not available.')
    const keys=await localRepository.identity(account!)
    if(result.public_key.x!==keys.publicKey.x)throw Error('This browser has not trusted the server-provided signing key.')
    const response=await fetch(path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal})
    if(response.status===401)this.expired(controller.signal)
    const cipher=await readCiphertext(response,undefined,{signal:controller.signal})
    const opened=await openArtifact(result.encryption,cipher,keys,{account_id:account!,workspace_id:entry.record.workspaceId,recording_id:entry.record.id,artifact:kind,artifact_id:entry.record.finals?.[kind]?.file.id??result.encryption.artifact_id})
    try{if(JSON.parse(new TextDecoder().decode(opened.metadata)).purpose!=='final')throw Error('The encrypted object is not a final recording.');bytes=opened.bytes}catch(error){opened.bytes.fill(0);throw error}finally{opened.metadata.fill(0)}
   }else{
    const output=entry.record.finals?.[kind];if(!output||!entry.destination)throw Error('This artifact has not finished encoding on this device.')
    bytes=await localRepository.read(entry.record,entry.destination,output.file)
   }
   if(version!==this.identityVersion||controller.signal.aborted||this.playbackRequest!==controller)return
   this.publish({playback:{url:URL.createObjectURL(new Blob([bytes],{type:'video/mp4'})),label:kind+' · '+entry.record.workspaceName,recordingId:entry.record.id,workspaceId:entry.record.workspaceId}})
  }catch(error){
   if(version===this.identityVersion&&this.playbackRequest===controller&&(!controller.signal.aborted||controller.signal.reason?.name==='TimeoutError'))this.publish({error:controller.signal.reason?.name==='TimeoutError'?controller.signal.reason.message:error instanceof Error?error.message:'Playback failed. The encrypted recording is retained.'})
  }finally{
   clearTimeout(timeout);sessionSignal.removeEventListener('abort',abort);bytes?.fill(0)
   if(this.playbackRequest===controller){this.playbackRequest=null;this.publish({playbackLoading:false})}
  }
 }
 closePlayback(){this.playbackRequest?.abort();this.playbackRequest=null;if(this.state.playback)URL.revokeObjectURL(this.state.playback.url);this.state.playback=null;this.publish({playback:null,playbackLoading:false})}
 async importRecovery(blob:Blob){
  const account=this.state.accountId;if(!account)return
  try{await localRepository.importPackage(blob,account,this.state.destination);await this.reload()}catch(error){this.fail(error)}
 }
}
export const recorderService=new RecorderService()
