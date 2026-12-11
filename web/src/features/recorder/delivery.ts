import type {Destination,LocalRecording,Output} from './types.ts'
import type {Identity,Kind,Sealed} from './crypto.ts'
import {basePath,uploadFinal} from './transport.ts'
import type {MediaTransport} from './transport.ts'
import {ApiError} from '../../lib/api.ts'
import {signStopped} from './stopped.ts'
import type {StoppedRequest} from './stopped.ts'

type Entry={record:LocalRecording;destination:Destination}
type Work={queued:boolean;fileId:string;progress:Output;retryAt:number;attempts:number;attention?:boolean}
export type DeliveryState={account:string;id:string;active?:number;outputs:Partial<Record<Kind,Work>>;finishRequested?:boolean;admitted?:boolean;serverFinalized?:boolean;admission?:StoppedRequest;admittedAt?:string;retryAt?:number;attempts?:number;attention?:boolean;error?:string}
export type DeliveryPorts={list:(account:string)=>Promise<DeliveryState[]>;entry:(account:string,id:string)=>Promise<Entry|undefined>;update:(account:string,id:string,change:(state:DeliveryState)=>DeliveryState)=>Promise<DeliveryState>;identity:(account:string)=>Promise<Identity>;prepare:(entry:Entry,kind:Kind)=>Promise<Sealed>;transport:(signal:AbortSignal)=>MediaTransport;lock:(name:string,work:()=>Promise<void>)=>Promise<void>;changed:()=>void;serverChanged?:()=>void}

// Queue progress is separate from encrypted recording manifests. Only the selected
// output's progress is merged in a short local transaction after each remote step.
export class CompanyDelivery {
 private account:string|null=null
 private ready=false
 private controller=new AbortController()
 private running=false
 private channel:BroadcastChannel|null=null
 private timer:ReturnType<typeof setTimeout>|undefined
 private ports:DeliveryPorts
 constructor(ports:DeliveryPorts){this.ports=ports}
 session(account:string|null,ready:boolean){
  if(account!==this.account||!ready){this.channel?.close();this.channel=null}
  if(account!==this.account||!ready){this.controller.abort();this.controller=new AbortController()}
  this.account=account;this.ready=ready;clearTimeout(this.timer)
  if(account&&ready&&!this.channel&&typeof window!=='undefined'&&typeof BroadcastChannel!=='undefined'){this.channel=new BroadcastChannel('screen-track-company-delivery');this.channel.onmessage=event=>{if(event.data?.account===this.account){this.ports.changed();this.wake()}}}
  if(account&&ready)this.wake()
 }
 private wake(delay=0){
  if(typeof window==='undefined'||!this.account||!this.ready)return
  clearTimeout(this.timer);this.timer=setTimeout(()=>{void this.runOnce().catch(()=>{}).finally(()=>this.wake(1500))},delay)
 }
 private notify(){this.ports.changed();this.channel?.postMessage({account:this.account})}
 async enqueue(entry:Entry,kind:Kind){
  const r=entry.record,output=r.finals[kind]
  if(!r.business)throw Error('Personal recordings stay local.')
  if(r.accountId!==this.account)throw Error('Sign into the recording account first.')
  if(!['saved','attention'].includes(r.phase)||!output||output.file.purpose!=='final'||!output.frames||!output.duration)throw Error('Finish and durably save the final artifact before upload.')
  await this.ports.update(r.accountId,r.id,state=>{
   const prior=state.outputs[kind]
   if(prior?.queued&&!prior.attention&&!state.attention&&prior.progress.state!=='received')return state
   state.attention=false;delete state.error
   state.outputs[kind]={queued:true,fileId:output.file.id,progress:{...structuredClone(output),...(prior?.progress??{}),state:'queued'},retryAt:prior?.retryAt??0,attempts:prior?.attempts??0}
   return state
  })
  this.notify();this.wake()
 }
 async finalize(entry:Entry){
  if(!entry.record.business||!entry.record.admitted||entry.record.serverFinalized||!entry.record.activeMs)return
  await this.ports.update(entry.record.accountId,entry.record.id,s=>({...s,finishRequested:true}))
  this.wake()
 }
 async runOnce(){
  const account=this.account,signal=this.controller.signal
  if(!account||!this.ready||this.running)return
  this.running=true
  try{await this.ports.lock('screen-track:company-delivery:'+account,async()=>{
   if(signal.aborted||account!==this.account)return
   const states=await this.ports.list(account)
   for(const state of states.slice(0,128)){
    if(signal.aborted||state.attention||(state.retryAt??0)>Date.now())continue
    const entry=await this.ports.entry(account,state.id);if(!entry||entry.record.accountId!==account)continue
    const kind=(['fast','screenshots'] as const).find(k=>state.outputs[k]?.queued&&!state.outputs[k]?.attention&&state.outputs[k]?.progress.state!=='received'&&(state.outputs[k]?.retryAt??0)<=Date.now())
    if(!kind&&!(state.finishRequested&&!state.serverFinalized))continue
    await this.process(entry,state,kind,signal);break
   }
  })}finally{this.running=false}
 }
 private async process(entry:Entry,state:DeliveryState,kind:Kind|undefined,signal:AbortSignal){
  const account=state.account,id=state.id,api=this.ports.transport(signal),r=structuredClone(entry.record)
  let transfer=false
  const check=()=>{if(signal.aborted||this.account!==account)throw new DOMException('Account context changed','AbortError')}
  const update=async(change:(state:DeliveryState)=>DeliveryState)=>{const result=await this.ports.update(account,id,change);if(!signal.aborted)this.notify();return result}
  try{
   check()
   if(!r.admitted&&!state.admitted){
    if(!kind)return
    if(!state.admission){const admission=await signStopped(r,await this.ports.identity(account));check();state=await update(s=>({...s,admission:s.admission??admission}))}
    check()
    const receipt=await api.request<{recording:{id:string;workspace_id:string;account_id:string;mode:string;active_ms:number;admission_kind:string};admitted_at:string;request_id:string}>(basePath(r)+'/admit-stopped','POST',state.admission)
    if(receipt.recording.id!==id||receipt.recording.workspace_id!==r.workspaceId||receipt.recording.account_id!==account||receipt.recording.mode!==r.mode||receipt.recording.active_ms!==r.activeMs||receipt.recording.admission_kind!=='stopped'||receipt.request_id!==state.admission!.claim.request_id||!Number.isFinite(Date.parse(receipt.admitted_at)))throw Error('The stopped admission receipt does not match this saved recording.')
    check();state=await update(s=>({...s,admitted:true,serverFinalized:true,admittedAt:receipt.admitted_at,attempts:0,retryAt:0}));r.admitted=true;r.serverFinalized=true;this.ports.serverChanged?.()
   }
   if(!r.serverFinalized&&!state.serverFinalized){
    check();await api.request(basePath(r)+'/finish','PUT',{capture_id:r.captureId,status:'local_finalized',active_ms:r.activeMs});check()
    state=await update(s=>({...s,serverFinalized:true,retryAt:0,attempts:0}));r.serverFinalized=true;this.ports.serverChanged?.()
   }
   if(!kind)return
   check();const fresh=await this.ports.entry(account,id),work=state.outputs[kind]
   if(!fresh||!work||fresh.record.finals[kind]?.file.id!==work.fileId)throw Error('The local final artifact changed. Keep both files and review this upload intent.')
   transfer=true;const file=await this.ports.prepare(fresh,kind);check()
   r.admitted=true;r.serverFinalized=true;r.finals[kind]={...fresh.record.finals[kind]!,...structuredClone(work.progress)};transfer=true
   await uploadFinal(r,kind,file,api,async()=>{check();const progress=structuredClone(r.finals[kind]!);await update(s=>{s.outputs[kind]={...s.outputs[kind]!,progress};return s})},signal)
   await update(s=>{s.outputs[kind]={...s.outputs[kind]!,retryAt:0,attempts:0};return s})
   if(r.finals[kind]?.state==='received')this.ports.serverChanged?.()
  }catch(error){
   if(signal.aborted)return
   const transient=error instanceof TypeError||error instanceof ApiError&&([0,401,408,429,500,502,503,504,507].includes(error.status)||error.code==='upload_busy')
   const message=error instanceof Error?error.message:'Company delivery requires attention. The local file is retained.'
   const attempts=Math.min(20,(transfer?state.outputs[kind!]!.attempts:state.attempts??0)+1)
   const retryAt=Date.now()+Math.max(Math.min(60000,1500*2**attempts),error instanceof ApiError?(error.retryAt??0)-Date.now():0)
   await update(s=>{
    if(transfer&&kind){const work=s.outputs[kind]!;work.progress.state=transient?'waiting':'attention';work.progress.error=message;work.retryAt=retryAt;work.attempts=attempts;work.attention=!transient}
    else {s.error=message;s.retryAt=retryAt;s.attempts=attempts;s.attention=!transient;for(const work of Object.values(s.outputs)){if(work&&work.progress.state!=='received'){work.progress.state=transient?'waiting':'attention';work.progress.error=message}}}
    return s
   })
  }
 }
}
