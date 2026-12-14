import type { RecordingMode } from './core/samplePlan.ts'
import type { Kind } from './crypto.ts'
export type Destination={label:string;directory:FileSystemDirectoryHandle|null}
export type ObjectRef={id:string;artifact:Kind;bytes:number;purpose:'sample'|'part'|'final'}
export type Output={file:ObjectRef;duration:number;frames:number;uploadId?:string;chunkBytes?:number;chunkRequests:Record<string,string>;completeId:string;state:'saved'|'queued'|'waiting'|'uploading'|'received'|'attention';error?:string}
export type LocalRecording={
 id:string;accountId:string;workspaceId:string;workspaceName:string;business:boolean;mode:RecordingMode;quality:'standard'|'high';destination:string;createdAt:string;requiresFolder?:boolean;
 phase:'capturing'|'paused'|'interrupted'|'finalizing'|'saved'|'attention';activeMs:number;lastWall:number;width:number;height:number;
 accepted:Record<Kind,number>;missed:Record<Kind,number>;pending:Record<Kind,ObjectRef[]>;parts:Record<Kind,ObjectRef[]>;finals:Partial<Record<Kind,Output>>;
 bytes:number;error?:string;encodingMs:number;captureId?:string;admitted:boolean;leaseUntil?:string;leaseLocalDeadline?:number;reservedUntil?:string;maxActiveMs:number;serverFinalized:boolean;stoppedAt?:string;admittedAt?:string;
}
export const kinds=(mode:RecordingMode):Kind[]=>mode==='both'?['fast','screenshots']:[mode]
export const LIMITS=Object.freeze({batch:10,queue:20,batchBytes:16*1024*1024,sampleBytes:4*1024*1024,recordBytes:1024*1024*1024,minFree:64*1024*1024,maxActiveMs:1800000,maxOutput:128*1024*1024})
