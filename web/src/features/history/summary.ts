import {asApiError,isCancelled} from '../../lib/api.ts'
import type {ApiError} from '../../lib/api.ts'
import type {RecordingApi} from './api.ts'
import type {LocalEntry} from './model.ts'
import {completedLocal} from './model.ts'
export function personalTotal(entries:LocalEntry[],accountId:string){
 const ids=new Set<string>()
 for(const {record:r} of entries)if(r.accountId===accountId&&!r.business&&completedLocal(r))ids.add(r.workspaceId+':'+r.id)
 return ids.size
}
type State={accountId:string|null;key:string;status:'idle'|'loading'|'ready'|'error';count:number|null;error:ApiError|null}
const empty=():State=>({accountId:null,key:'',status:'idle',count:null,error:null})
export class SummaryStore{
 private state=empty();private version=0;private request=new AbortController();private listeners=new Set<()=>void>()
 private api:Pick<RecordingApi,'summary'>;private expired:()=>void
 constructor(api:Pick<RecordingApi,'summary'>,expired:()=>void=()=>{}){this.api=api;this.expired=expired}
 getSnapshot=()=>this.state
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn)}}
 private publish(state:State){this.state=state;for(const fn of this.listeners)fn()}
 async configure(accountId:string|null,key=''){if(!accountId){this.stop();return}if(accountId===this.state.accountId&&key===this.state.key)return;this.publish({...empty(),accountId,key});await this.refresh()}
 async refresh(){
  if(!this.state.accountId||(this.state.error?.retryAt??0)>Date.now())return
  this.request.abort();const request=new AbortController();this.request=request;const version=++this.version,scope=this.state
  this.publish({...scope,status:'loading',count:null,error:null})
  try{const count=await this.api.summary(request.signal);if(version===this.version&&!request.signal.aborted)this.publish({...scope,status:'ready',count,error:null})}
  catch(error){if(version!==this.version||request.signal.aborted||isCancelled(error))return;const e=asApiError(error);if(e.status===401){this.stop();this.expired()}else this.publish({...scope,status:'error',count:null,error:e})}
 }
 stop(){++this.version;this.request.abort();this.publish(empty())}
}
