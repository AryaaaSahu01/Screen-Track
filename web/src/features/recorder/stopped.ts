import {concat,utf8,unhex,u64,b64,signerId} from './crypto.ts'
import type {Identity} from './crypto.ts'
import type {LocalRecording} from './types.ts'

export type StoppedClaim={format_version:1;account_id:string;workspace_id:string;recording_id:string;request_id:string;mode:'fast'|'screenshots'|'both';active_ms:number;client_started_at_ms:number;client_stopped_at_ms:number;signing_key_id:string}
export type StoppedRequest={claim:StoppedClaim;signature:string}
export function stoppedBytes(c:StoppedClaim){
 if(c.format_version!==1||!Number.isSafeInteger(c.active_ms)||c.active_ms<=0||!Number.isSafeInteger(c.client_started_at_ms)||!Number.isSafeInteger(c.client_stopped_at_ms)||c.client_started_at_ms<946684800000||c.client_stopped_at_ms>4102444800000||c.client_stopped_at_ms<c.client_started_at_ms||c.active_ms>c.client_stopped_at_ms-c.client_started_at_ms+1000)throw Error('Invalid client-reported stopped recording times.')
 const mode={fast:1,screenshots:2,both:3}[c.mode];if(!mode||!/^[a-f0-9]{64}$/.test(c.signing_key_id))throw Error('Invalid stopped recording identity.')
 const ids=[c.account_id,c.workspace_id,c.recording_id,c.request_id].map(id=>{if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)||/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(id))throw Error('Invalid stopped recording ID.');return unhex(id.replaceAll('-',''))})
 return concat(utf8('Screen-Track stopped recording admission v1\0'),...ids,Uint8Array.of(mode),u64(c.active_ms),u64(c.client_started_at_ms),u64(c.client_stopped_at_ms),unhex(c.signing_key_id))
}
export async function signStopped(record:LocalRecording,keys:Identity):Promise<StoppedRequest>{
 if(record.admitted||!record.business||!['saved','attention'].includes(record.phase)||!record.stoppedAt)throw Error('Only a stopped, saved, unadmitted company recording can request admission.')
 const claim:StoppedClaim={format_version:1,account_id:record.accountId,workspace_id:record.workspaceId,recording_id:record.id,request_id:crypto.randomUUID(),mode:record.mode,active_ms:record.activeMs,client_started_at_ms:Date.parse(record.createdAt),client_stopped_at_ms:Date.parse(record.stoppedAt),signing_key_id:await signerId(keys)}
 return {claim,signature:b64(new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,stoppedBytes(claim))))}
}
