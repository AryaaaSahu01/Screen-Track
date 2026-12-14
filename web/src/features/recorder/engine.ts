import { ActiveClock } from './core/activeClock.ts'
import { SamplePlan, presentationTiming, isBeforeRecordingEnd } from './core/samplePlan.ts'
import { kinds, LIMITS } from './types.ts'
import type { Destination, LocalRecording, ObjectRef } from './types.ts'
import type { Bytes, Kind } from './crypto.ts'
export type EnginePorts={
 repo:{write:(r:LocalRecording,d:Destination,k:Kind,b:Bytes,p:ObjectRef['purpose'],meta?:Record<string,unknown>)=>Promise<ObjectRef>;save:(r:LocalRecording,d:Destination)=>Promise<void>;read:(r:LocalRecording,d:Destination,f:ObjectRef)=>Promise<Bytes>};
 encoder:{batch:(k:Kind,b:Bytes[],w:number,h:number)=>Promise<Bytes>;concat:(p:Bytes[])=>Promise<Bytes>;close:()=>void};
 frame:()=>Promise<{bytes:Bytes;width:number;height:number}>;now?:()=>number;encodingNow?:()=>number;wall?:()=>number;stopSource:()=>void;changed?:()=>void;
}
export class RecorderEngine{
 readonly record:LocalRecording
 readonly destination:Destination
 private ports:EnginePorts
 private clock:ActiveClock
 private plan:SamplePlan
 private base:number
 private ended:number|null=null
 private pending:Promise<void>|null=null
 private stopping:Promise<void>|null=null
 private cancelled=false
 constructor(record:LocalRecording,destination:Destination,ports:EnginePorts){
  this.record=record;this.destination=destination;this.ports=ports;this.clock=new ActiveClock(ports.now);this.base=record.activeMs
  this.plan=new SamplePlan(record.mode)
  if(this.base>0)this.plan.takeDue(this.base)
 }
 start(){this.clock.start();this.record.phase='capturing';this.changed()}
 active(){return Math.min(this.record.maxActiveMs,this.base+this.clock.snapshot().activeMs)}
 pause(){if(this.clock.snapshot().state==='running')this.clock.pause();this.record.activeMs=this.active();this.record.phase='paused';this.changed()}
 private atOutputBudget(){return kinds(this.record.mode).some(k=>this.record.parts[k].reduce((n,p)=>n+p.bytes,0)>=LIMITS.maxOutput/2)}
 resume(){if(this.atOutputBudget())throw Error('Stop this recording to finish within its local video size limit.');if(this.ended!==null)throw Error('This recording has stopped. Reopen its recovery entry.');this.clock.resume();this.record.phase='capturing';delete this.record.error;this.changed()}
 private changed(){this.ports.changed?.()}
 async checkpoint(){this.record.activeMs=Math.floor(this.active());this.record.lastWall=(this.ports.wall??Date.now)();await this.ports.repo.save(this.record,this.destination)}
 tick():Promise<void>{
  // Every timer observation proves liveness, even while the previous sample encodes.
  this.ports.now?.()
  if(this.pending)return this.pending
  if(this.record.phase!=='capturing'||this.ended!==null)return Promise.resolve()
  this.pending=this.sample().finally(()=>{this.pending=null});return this.pending
 }
 private async sample(){
  const r=this.record,observed=this.active()
  if(observed>=r.maxActiveMs){this.pause();r.error='The active-time reservation limit is reached. Stop to finish this recording.';this.changed();return}
  const due=this.plan.takeDue(observed)
  if(!due.length)return
  const committed=new Set<Kind>(),registeredMisses=new Set<Kind>()
  try{
   if(kinds(r.mode).some(k=>r.pending[k].length>=LIMITS.queue))throw Error('The local encoding queue is full. Capture paused before accepting more samples.')
   const frame=await this.ports.frame()
   if(this.ended!==null&&!isBeforeRecordingEnd(observed,this.ended)){frame.bytes.fill(0);return}
   if(frame.bytes.length>LIMITS.sampleBytes)throw Error('A captured sample exceeds the 4 MiB limit.')
   if(r.width&&r.width!==frame.width||r.height&&r.height!==frame.height)throw Error('The source dimensions changed. Stop this recording and start a fresh one to preserve its aspect ratio.')
   r.width=frame.width;r.height=frame.height
   try{
    for(const request of due){
     const kind:Kind=request.kind==='fast'?'fast':'screenshots'
     r.missed[kind]+=request.missedSlots;registeredMisses.add(kind)
     const ref=await this.ports.repo.write(r,this.destination,kind,frame.bytes,'sample',{slot:request.slot,active_ms:observed})
     r.pending[kind].push(ref);r.accepted[kind]++;r.bytes+=ref.bytes;r.activeMs=Math.floor(this.active());r.lastWall=(this.ports.wall??Date.now)()
     try{await this.ports.repo.save(r,this.destination)}catch(error){r.pending[kind].pop();r.accepted[kind]--;r.bytes-=ref.bytes;throw error}
     committed.add(kind);this.changed()
    }
   }finally{frame.bytes.fill(0)}
   for(const kind of kinds(r.mode))if(r.pending[kind].length>=LIMITS.batch)await this.encode(kind)
  }catch(error){
   for(const request of due){const kind:Kind=request.kind==='fast'?'fast':'screenshots';if(!committed.has(kind))r.missed[kind]+=(registeredMisses.has(kind)?0:request.missedSlots)+1}
   if(this.ended===null)this.pause()
   r.error=error instanceof Error?error.message:'The sample could not be saved. Encrypted data already committed is retained.'
   this.changed()
  }
 }
 private async encode(kind:Kind){
  const r=this.record,refs=r.pending[kind].slice(0,LIMITS.batch),frames:Bytes[]=[]
  if(!refs.length)return
  const start=(this.ports.encodingNow??performance.now.bind(performance))()
  try{
   let inputBytes=0
   for(const ref of refs){
    const frame=await this.ports.repo.read(r,this.destination,ref)
    if(frame.length>LIMITS.sampleBytes){frame.fill(0);throw Error('A saved sample exceeds the supported limit.')}
    if(inputBytes+frame.length>LIMITS.batchBytes){frame.fill(0);break}
    frames.push(frame);inputBytes+=frame.length
   }
   refs.splice(frames.length)
   const out=await this.ports.encoder.batch(kind,frames,r.width,r.height)
   try{
    const part=await this.ports.repo.write(r,this.destination,kind,out,'part',{frames:refs.length})
    r.parts[kind].push(part);r.pending[kind].splice(0,refs.length);r.bytes+=part.bytes
    try{await this.ports.repo.save(r,this.destination)}catch(error){r.parts[kind].pop();r.pending[kind].unshift(...refs);r.bytes-=part.bytes;throw error}
    if(r.phase==='capturing'&&this.atOutputBudget()){this.pause();r.error='The local video size limit is approaching. Stop to finish; committed encrypted samples are retained.';await this.ports.repo.save(r,this.destination)}
   }finally{out.fill(0)}
  }finally{for(const b of frames)b.fill(0);r.encodingMs+=Math.max(0,(this.ports.encodingNow??performance.now.bind(performance))()-start)}
 }
 cancel(){if(this.ended===null)return;this.cancelled=true;this.record.error='Processing cancelled. Committed encrypted samples and completed artifacts are retained.';this.ports.encoder.close();this.changed()}
 stop(keepSource=false):Promise<void>{
  if(this.stopping)return this.stopping
  if(this.clock.snapshot().state!=='idle')this.ended=Math.min(this.record.maxActiveMs,this.base+this.clock.stop().activeMs)
  else this.ended=this.record.activeMs
  this.record.activeMs=Math.floor(this.ended)
  if(!keepSource)this.ports.stopSource()
  this.record.stoppedAt??=new Date().toISOString();this.record.phase='finalizing';this.changed()
  this.stopping=(async()=>{
   await this.pending
   await this.ports.repo.save(this.record,this.destination)
   for(const kind of kinds(this.record.mode)){
    if(this.cancelled)break
    if(this.record.finals[kind])continue
    const parts:Bytes[]=[]
    try{
     while(this.record.pending[kind].length)await this.encode(kind)
     if(!this.record.parts[kind].length)throw Error('No samples were saved for '+kind+'.')
     for(const ref of this.record.parts[kind]){
      if(parts.reduce((n,b)=>n+b.length,0)+ref.bytes>LIMITS.maxOutput)throw Error('The final recording exceeds the 128 MiB supported limit.')
      parts.push(await this.ports.repo.read(this.record,this.destination,ref))
     }
     const bytes=await this.ports.encoder.concat(parts)
     try{
      const count=this.record.accepted[kind],last=presentationTiming(kind==='fast'?'fast':'screenshot',count-1),duration=(last.timestampUs+last.durationUs)/1e6
      const ref=await this.ports.repo.write(this.record,this.destination,kind,bytes,'final',{frames:count,duration,width:this.record.width,height:this.record.height,active_ms:this.record.activeMs,missed:this.record.missed[kind],mime:'video/mp4'})
      this.record.finals[kind]={file:ref,frames:count,duration,chunkRequests:{},completeId:crypto.randomUUID(),state:'saved'};this.record.bytes+=ref.bytes
      try{await this.ports.repo.save(this.record,this.destination)}catch(error){delete this.record.finals[kind];this.record.bytes-=ref.bytes;throw error}
     }finally{bytes.fill(0)}
    }catch(error){this.record.error=error instanceof Error?error.message:'Local encoding failed. Retry the retained encrypted inputs.'}finally{for(const p of parts)p.fill(0);this.changed()}
   }
   this.record.phase=kinds(this.record.mode).every(k=>this.record.finals[k])?'saved':'attention'
   if(this.record.phase==='saved')delete this.record.error
   await this.ports.repo.save(this.record,this.destination);this.changed()
  })().finally(()=>this.ports.encoder.close())
  return this.stopping
 }
}
