import {ApiError,createApi,isUUID,workspaceResponse} from '../../lib/api.ts'
import type {Workspace} from '../../lib/api.ts'
export type Member={account_id:string;email:string;display_name:string;role:string;active:boolean;joined_at:string}
export type Invitation={id:string;email:string;role:string;created_at:string;expires_at:string;accepted_at:string|null;revoked_at:string|null}
export type Assignment={reviewer_id:string;subject_id:string;created_at:string}
export type Transfer={id:string;from_account_id:string;to_account_id:string;created_at:string;expires_at:string}
export type Audit={id:number;actor_id:string|null;action:string;target_id:string|null;subject_id:string|null;happened_at:string}
export type Usage={month:string;used_ms:number;reserved_ms:number;open_reservations:number;monthly_limit_ms:number;session_limit_ms:number}
export type Collection='members'|'invitations'|'reviewer-assignments'|'audit'
export type Rows={members:Member;invitations:Invitation;'reviewer-assignments':Assignment;audit:Audit}
export type Page<T>={items:T[];next_cursor?:string}
export const roles=['member','coordinator','reviewer'] as const
export const permissions=(w:Pick<Workspace,'kind'|'role'>)=>({directory:w.kind==='business'&&['owner','coordinator'].includes(w.role),admin:w.kind==='business'&&w.role==='owner',usage:w.kind==='business'&&['owner','coordinator'].includes(w.role),settings:w.role==='owner'})
export function invitationToken(){const bytes=crypto.getRandomValues(new Uint8Array(32));return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')}
export function validInvitationToken(value:string){return /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)}
const invalid=()=>new ApiError('invalid','Check the workspace, member or cursor.')
const id=(v:string)=>{if(!isUUID(v))throw invalid();return v}
const base=(w:string)=>'/api/v1/workspaces/'+id(w)
const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid response');return v as Record<string,unknown>}
const str=(v:unknown)=>{if(typeof v!=='string')throw Error('Invalid response');return v}
const date=(v:unknown)=>{const d=str(v);if(!Number.isFinite(Date.parse(d)))throw Error('Invalid date');return d}
const uuid=(v:unknown)=>id(str(v))
const memberRole=(v:unknown)=>{if(!['owner',...roles].includes(str(v)))throw Error('Invalid role');return str(v)}
function row<C extends Collection>(kind:C,value:unknown):Rows[C]{
 const r=obj(value)
 if(kind==='members'){uuid(r.account_id);str(r.email);str(r.display_name);memberRole(r.role);date(r.joined_at);if(typeof r.active!=='boolean')throw Error('Invalid membership')}
 if(kind==='invitations'){uuid(r.id);str(r.email);memberRole(r.role);date(r.created_at);date(r.expires_at);for(const k of ['accepted_at','revoked_at'])if(r[k]!==null)date(r[k])}
 if(kind==='reviewer-assignments'){uuid(r.reviewer_id);uuid(r.subject_id);date(r.created_at)}
 if(kind==='audit'){if(!Number.isSafeInteger(r.id)||Number(r.id)<1)throw Error('Invalid audit');str(r.action);date(r.happened_at);for(const k of ['actor_id','target_id','subject_id'])if(r[k]!==null)uuid(r[k])}
 return r as Rows[C]
}
function transfer(value:unknown):Transfer {const r=obj(value);for(const k of ['id','from_account_id','to_account_id'])uuid(r[k]);date(r.created_at);date(r.expires_at);return r as Transfer}
function cursor(kind:Collection,value:string){return kind==='audit'?/^[1-9]\d{0,18}$/.test(value):kind==='reviewer-assignments'?value.split('.').length===2&&value.split('.').every(isUUID):isUUID(value)}
export function createManagementApi(client=createApi()){
 const mutation=<T>(w:string,path:string,method:'POST'|'PUT'|'DELETE',body:unknown,decode:((v:unknown)=>T)|null,signal?:AbortSignal)=>client.mutate(base(w)+path,method,body,decode,signal)
 return {
 page:async<C extends Collection>(w:string,kind:C,after?:string,signal?:AbortSignal):Promise<Page<Rows[C]>>=>{
  if(after&&!cursor(kind,after))throw invalid()
  return client.read(base(w)+'/'+kind+'?limit=30'+(after?'&cursor='+encodeURIComponent(after).replaceAll('.','%2E'):''),v=>{const p=obj(v);if(!Array.isArray(p.items)||p.items.length>30)throw Error('Invalid page');if(p.next_cursor&&!cursor(kind,str(p.next_cursor)))throw Error('Invalid cursor');return {items:p.items.map(v=>row(kind,v)),...(p.next_cursor?{next_cursor:str(p.next_cursor)}:{})}},signal)
 },
 update:(w:string,name:string,time_zone:string,signal?:AbortSignal)=>mutation(w,'','PUT',{name,time_zone},workspaceResponse,signal),
 role:async(w:string,account:string,role:string,signal?:AbortSignal)=>{if(!roles.includes(role as typeof roles[number]))throw invalid();return mutation<void>(w,'/members/'+id(account)+'/role','PUT',{role},null,signal)},
 remove:(w:string,account:string,signal?:AbortSignal)=>mutation<void>(w,'/members/'+id(account),'DELETE',undefined,null,signal),
 invite:async(w:string,email:string,role:string,token:string,signal?:AbortSignal)=>{if(!validInvitationToken(token)||!roles.includes(role as typeof roles[number])||email.length>254||!/^[^@\s"<>]+@[^@\s"<>]+$/.test(email))throw new ApiError('invalid','Enter a valid email and role.');return mutation(w,'/invitations','POST',{email,role,token},v=>row('invitations',v),signal)},
 revoke:(w:string,invitation:string,signal?:AbortSignal)=>mutation<void>(w,'/invitations/'+id(invitation),'DELETE',undefined,null,signal),
 join:async(token:string,signal?:AbortSignal)=>{if(!validInvitationToken(token))throw new ApiError('invalid','Enter the complete invitation code.');return client.mutate('/api/v1/invitations/accept','POST',{token},workspaceResponse,signal)},
 assignment:(w:string,reviewer:string,subject:string,add:boolean,signal?:AbortSignal)=>mutation<void>(w,'/reviewer-assignments/'+id(reviewer)+'/'+id(subject),add?'PUT':'DELETE',undefined,null,signal),
 transfer:(w:string,signal?:AbortSignal)=>client.read(base(w)+'/ownership-transfer',transfer,signal),
 requestTransfer:(w:string,account_id:string,signal?:AbortSignal)=>mutation(w,'/ownership-transfer','POST',{account_id:id(account_id)},transfer,signal),
 cancelTransfer:(w:string,t:string,signal?:AbortSignal)=>mutation<void>(w,'/ownership-transfer/'+id(t),'DELETE',undefined,null,signal),
 acceptTransfer:(w:string,t:string,signal?:AbortSignal)=>mutation(w,'/ownership-transfer/'+id(t)+'/accept','POST',undefined,workspaceResponse,signal),
 archive:(w:string,signal?:AbortSignal)=>mutation<void>(w,'/archive','POST',undefined,null,signal),
 leave:(w:string,signal?:AbortSignal)=>mutation<void>(w,'/leave','POST',undefined,null,signal),
 usage:(w:string,month:string,signal?:AbortSignal)=>{if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw invalid();return client.read(base(w)+'/usage?month='+month,v=>{const r=obj(v);if(r.month!==month)throw Error('Invalid month');for(const k of ['used_ms','reserved_ms','open_reservations','monthly_limit_ms','session_limit_ms'])if(!Number.isSafeInteger(r[k])||Number(r[k])<0)throw Error('Invalid usage');return r as Usage},signal)},
 }
}
export type ManagementApi=ReturnType<typeof createManagementApi>
