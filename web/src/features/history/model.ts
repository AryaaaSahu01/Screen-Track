import type { Workspace } from '../../lib/api.ts'
import type { Destination, LocalRecording } from '../recorder/types.ts'
import type { ServerRecording } from './api.ts'
export type LocalEntry = {record:LocalRecording;destination:Destination}
export type RecordingRow = {id:string;accountId:string;workspaceId:string;mode:string;createdAt:string;activeMs:number|null;phase:string;local?:LocalEntry;server?:ServerRecording}
export function validMonth(month:string):boolean { return /^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&Number(month.slice(0,4))>=1 }
function utc(day:string):Date { const d=new Date(0);d.setUTCFullYear(Number(day.slice(0,4)),Number(day.slice(5,7))-1,Number(day.slice(8,10)));d.setUTCHours(12,0,0,0);return d }
function iso(d:Date):string{return d.toISOString().slice(0,10)}
export function validDay(day:string):boolean {return /^\d{4}-\d{2}-\d{2}$/.test(day)&&validMonth(day.slice(0,7))&&iso(utc(day))===day}
export function calendarDays(month:string):(string|null)[] {
 if(!validMonth(month))throw Error('Invalid month')
 const first=utc(month+'-01'),offset=(first.getUTCDay()+6)%7
 return Array.from({length:42},(_,i)=>{const d=new Date(first);d.setUTCDate(i-offset+1);const day=iso(d);return day.slice(0,7)===month?day:null})
}
export function changeMonth(month:string,delta:number):string {
 if(!validMonth(month))throw Error('Invalid month')
 const d=utc(month+'-01');d.setUTCMonth(d.getUTCMonth()+delta);const result=iso(d).slice(0,7)
 if(!validMonth(result))throw Error('Month is outside supported years');return result
}
export function moveDay(day:string,delta:number):string {if(!validDay(day))throw Error('Invalid date');const d=utc(day);d.setUTCDate(d.getUTCDate()+delta);return iso(d)}
export function dayInZone(timestamp:string,timeZone:string):string {
 const p=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',calendar:'gregory'}).formatToParts(new Date(timestamp))
 const part=(type:string)=>p.find(x=>x.type===type)!.value
 return part('year').padStart(4,'0')+'-'+part('month')+'-'+part('day')
}
export function completedLocal(r:LocalRecording):boolean {
 return ['saved','attention'].includes(r.phase)&&r.activeMs>0&&Object.values(r.finals).some(o=>o&&o.frames>0&&o.duration>0&&o.file.bytes>0)
}
export function localCounts(entries:LocalEntry[],accountId:string,workspace:Pick<Workspace,'id'|'time_zone'>,month:string):Record<string,number> {
 const counts:Record<string,number>={},seen=new Set<string>()
 for(const {record:r} of entries){if(r.accountId!==accountId||r.workspaceId!==workspace.id||seen.has(r.id)||!completedLocal(r))continue
 seen.add(r.id);const day=dayInZone(r.createdAt,workspace.time_zone);if(day.startsWith(month+'-'))counts[day]=(counts[day]??0)+1}
 return counts
}
export function mergeRecordings(accountId:string,workspace:Pick<Workspace,'id'|'kind'>,locals:LocalEntry[],servers:ServerRecording[]):RecordingRow[] {
 const map=new Map<string,RecordingRow>(),key=(account:string,id:string)=>account+':'+workspace.id+':'+id
 for(const entry of locals){const r=entry.record;if(r.accountId!==accountId||r.workspaceId!==workspace.id)continue
 map.set(key(r.accountId,r.id),{id:r.id,accountId:r.accountId,workspaceId:r.workspaceId,mode:r.mode,createdAt:r.createdAt,activeMs:r.activeMs,phase:r.phase,local:entry})}
 if(workspace.kind==='business')for(const s of servers){if(s.workspace_id!==workspace.id)continue;const k=key(s.account_id,s.id),old=map.get(k)
 map.set(k,{...old,id:s.id,accountId:s.account_id,workspaceId:s.workspace_id,mode:s.mode,createdAt:s.captured_at??s.started_at,activeMs:s.active_ms,phase:s.status,server:s})}
 return [...map.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id))
}
export function recordName(row:RecordingRow,timeZone:string):string {return 'Recording · '+new Intl.DateTimeFormat(undefined,{timeZone,dateStyle:'medium',timeStyle:'short'}).format(new Date(row.createdAt))}
export function visibleRecordings(rows:RecordingRow[],filter:{month:string|null;date:string|null;query:string;mode?:string;timeZone:string}):RecordingRow[] {
 const q=filter.query.trim().toLocaleLowerCase()
 return rows.filter(r=>{const day=dayInZone(r.createdAt,filter.timeZone)
 return (!filter.date||day===filter.date)&&(!filter.month||day.startsWith(filter.month+'-'))&&(!filter.mode||filter.mode==='all'||r.mode===filter.mode)&&(!q||(recordName(r,filter.timeZone)+' '+r.mode+' '+r.phase).toLocaleLowerCase().includes(q))})
}
export function duration(ms:number|null):string {if(ms===null)return 'Not finalized';const seconds=Math.floor(ms/1000);return Math.floor(seconds/60)+'m '+String(seconds%60).padStart(2,'0')+'s'}
export const modeName=(mode:string)=>mode==='both'?'Both':mode==='fast'?'Fast':'Screenshots'
