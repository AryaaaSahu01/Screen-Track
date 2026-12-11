import {ApiError,createApi,isUUID} from '../../lib/api.ts'
import {validDay,validMonth} from './model.ts'
import type {Descriptor,Kind} from '../recorder/crypto.ts'
export type ServerRecording={id:string;workspace_id:string;account_id:string;mode:'fast'|'screenshots'|'both';status:'open'|'local_finalized'|'abandoned';active_ms:number|null;started_at:string;closed_at:string|null;cloud_available:boolean;cloud_playable:boolean;media_protection:'legacy_plaintext'|'encrypted_v1';captured_at?:string;admission_kind?:'live'|'stopped';client_started_at?:string|null;client_stopped_at?:string|null}
export type RecordingPage={items:ServerRecording[];next_cursor?:string}
export type CalendarData={month:string;time_zone:string;days:{day:string;sessions:number}[]}
export type RecordingFilter={month?:string;date?:string;cursor?:string;limit?:number}
export type EncryptionInfo={encryption:Descriptor;public_key:JsonWebKey;verification:string;state:string}
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid response');return v as Record<string,unknown>}
const text=(v:unknown):string=>{if(typeof v!=='string')throw Error('Invalid text');return v}
const id=(v:unknown):string=>{if(!isUUID(v))throw Error('Invalid id');return v}
function recording(v:unknown,workspace:string):ServerRecording {
 const r=object(v)
 if(id(r.workspace_id)!==workspace||!['fast','screenshots','both'].includes(text(r.mode))||!['open','local_finalized','abandoned'].includes(text(r.status))||!['legacy_plaintext','encrypted_v1'].includes(text(r.media_protection)))throw Error('Invalid recording scope')
 if(r.active_ms!==null&&(!Number.isSafeInteger(r.active_ms)||Number(r.active_ms)<0))throw Error('Invalid duration')
 if(!Number.isFinite(Date.parse(text(r.started_at)))||(r.closed_at!==null&&!Number.isFinite(Date.parse(text(r.closed_at)))))throw Error('Invalid date')
 if(typeof r.cloud_available!=='boolean'||typeof r.cloud_playable!=='boolean')throw Error('Invalid availability')
 if(r.admission_kind!==undefined&&!['live','stopped'].includes(String(r.admission_kind)))throw Error('Invalid admission provenance')
 for(const name of ['captured_at','client_started_at','client_stopped_at'])if(r[name]!==undefined&&r[name]!==null&&!Number.isFinite(Date.parse(text(r[name]))))throw Error('Invalid capture provenance')
 if(r.admission_kind==='stopped'&&(typeof r.client_started_at!=='string'||typeof r.client_stopped_at!=='string'||r.captured_at!==r.client_started_at||Date.parse(r.client_stopped_at)<Date.parse(r.client_started_at)))throw Error('Incomplete client-reported capture provenance')
 return {...r,id:id(r.id),account_id:id(r.account_id)} as ServerRecording
}
const validCursor=(v:string)=>/^[A-Za-z0-9_-]{1,512}$/.test(v)
function base(w:string,r?:string){if(!isUUID(w)||(r&&!isUUID(r)))throw new ApiError('invalid','Invalid recording link.');return '/api/v1/workspaces/'+w+'/recordings'+(r?'/'+r:'')}
export function createRecordingApi(client=createApi()){
 return {
 summary:async(signal?:AbortSignal):Promise<number>=>client.read('/api/v1/recordings/summary',v=>{const n=object(v).visible_business_sessions;if(!Number.isSafeInteger(n)||Number(n)<0)throw Error('Invalid recording summary');return Number(n)},signal),
 recordings:async(w:string,filter:RecordingFilter={},signal?:AbortSignal):Promise<RecordingPage>=>{
  const p=new URLSearchParams({limit:String(filter.limit??20)})
  if(filter.month&&filter.date)throw new ApiError('invalid','Use either date or month.')
  if(filter.month&&!validMonth(filter.month)||filter.date&&!validDay(filter.date)||filter.cursor&&!validCursor(filter.cursor)||!Number.isInteger(filter.limit??20)||(filter.limit??20)<1||(filter.limit??20)>100)throw new ApiError('invalid','Invalid recording filter.')
  for(const k of ['month','date','cursor'] as const)if(filter[k])p.set(k,filter[k]!)
  return client.read(base(w)+'?'+p.toString(),v=>{const page=object(v);if(!Array.isArray(page.items)||page.items.length>100)throw Error('Invalid page')
   if(page.next_cursor!==undefined&&!validCursor(text(page.next_cursor)))throw Error('Invalid cursor')
   return {items:page.items.map(r=>recording(r,w)),...(page.next_cursor?{next_cursor:text(page.next_cursor)}:{})}},signal)
 },
 recording:async(w:string,r:string,signal?:AbortSignal)=>client.read(base(w,r),v=>{const value=recording(v,w);if(value.id!==r)throw Error('Wrong recording');return value},signal),
 calendar:async(w:string,month:string,signal?:AbortSignal):Promise<CalendarData>=>{
  if(!validMonth(month))throw new ApiError('invalid','Invalid month.');base(w)
  return client.read('/api/v1/workspaces/'+w+'/calendar?month='+month,v=>{const c=object(v);if(c.month!==month||!Array.isArray(c.days)||c.days.length>31)throw Error('Invalid calendar')
   const zone=text(c.time_zone);new Intl.DateTimeFormat('en',{timeZone:zone}).format();const seen=new Set<string>()
   const days=c.days.map(v=>{const d=object(v),day=text(d.day);if(!validDay(day)||!day.startsWith(month+'-')||seen.has(day)||!Number.isSafeInteger(d.sessions)||Number(d.sessions)<0)throw Error('Invalid calendar date');seen.add(day);return {day,sessions:Number(d.sessions)}})
   return {month,time_zone:zone,days}},signal)
 },
 encryption:async(w:string,r:string,kind:Kind,signal?:AbortSignal):Promise<EncryptionInfo>=>client.read(base(w,r)+'/media/'+kind+'/encryption',v=>{
  const value=object(v),d=object(value.encryption),key=object(value.public_key)
  if(d.account_id===undefined||d.workspace_id!==w||d.recording_id!==r||d.artifact!==kind||value.state!=='ready'||value.verification!=='ciphertext_signature'||key.kty!=='OKP'||key.crv!=='Ed25519'||typeof key.x!=='string')throw Error('Invalid encrypted artifact context')
  return value as unknown as EncryptionInfo
 },signal),
 mediaHead:async(w:string,r:string,kind:Kind,signal?:AbortSignal)=>client.head(base(w,r)+'/media/'+kind,signal),
 }
}
export type RecordingApi=ReturnType<typeof createRecordingApi>
