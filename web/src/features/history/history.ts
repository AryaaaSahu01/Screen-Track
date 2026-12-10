import {ApiError,asApiError,isCancelled} from '../../lib/api.ts'
import type {Workspace} from '../../lib/api.ts'
import type {CalendarData,RecordingApi,ServerRecording} from './api.ts'
export type HistoryScope={accountId:string;workspace:Workspace;month:string;date:string|null;recent:boolean}
type LoadStatus='idle'|'loading'|'ready'|'error'
type HistoryState={scope:HistoryScope|null;generation:number;page:{status:LoadStatus;items:ServerRecording[];nextCursor?:string;error:ApiError|null};calendar:{status:LoadStatus;data:CalendarData|null;error:ApiError|null};detail:{status:LoadStatus;item:ServerRecording|null;error:ApiError|null}}
const empty=(generation:number,scope:HistoryScope|null=null):HistoryState=>({scope,generation,page:{status:'idle',items:[],error:null},calendar:{status:'idle',data:null,error:null},detail:{status:'idle',item:null,error:null}})
export class HistoryStore {
 private state=empty(0);private listeners=new Set<()=>void>();private epoch=0;private controller=new AbortController();private detailController=new AbortController();private cursors=new Set<string>()
 private api:Pick<RecordingApi,'recordings'|'calendar'|'recording'>;private onExpired:()=>void
 constructor(api:Pick<RecordingApi,'recordings'|'calendar'|'recording'>,options:{onExpired?:()=>void}={}){this.api=api;this.onExpired=options.onExpired??(()=>{})}
 getSnapshot=()=>this.state
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn)}}
 private publish(next:HistoryState){this.state=next;for(const fn of this.listeners)fn()}
 private failure(error:unknown,epoch:number):ApiError|null {if(epoch!==this.epoch||isCancelled(error))return null;const e=asApiError(error);if(e.status===401){this.reset();this.onExpired();return null}return e}
 private reset(){this.epoch++;this.controller.abort();this.detailController.abort();this.cursors.clear();this.publish(empty(this.epoch))}
 async configure(scope:HistoryScope|null,force=false):Promise<void>{
  const key=(s:HistoryScope|null)=>s?JSON.stringify([s.accountId,s.workspace.id,s.workspace.kind,s.workspace.role,s.workspace.time_zone,s.month,s.date,s.recent]):''
  if(!force&&key(scope)===key(this.state.scope))return
  this.reset();if(!scope)return
  this.controller=new AbortController();this.publish(empty(this.epoch,scope));const epoch=this.epoch
  if(scope.workspace.kind==='personal'){this.publish({...this.state,page:{status:'ready',items:[],error:null},calendar:{status:'ready',data:null,error:null}});return}
  this.publish({...this.state,page:{...this.state.page,status:'loading'},calendar:{...this.state.calendar,status:'loading'}})
  await Promise.all([this.page(epoch),this.api.calendar(scope.workspace.id,scope.month,this.controller.signal).then(data=>{if(epoch===this.epoch)this.publish({...this.state,calendar:{status:'ready',data,error:null}})}).catch(error=>{const e=this.failure(error,epoch);if(e)this.publish({...this.state,calendar:{status:'error',data:null,error:e}})})])
 }
 private async page(epoch:number,cursor?:string){
  const s=this.state.scope;if(!s)return
  try{const filter={...(s.recent?{}:s.date?{date:s.date}:{month:s.month}),...(cursor?{cursor}:{}),limit:s.recent?6:20}
   const p=await this.api.recordings(s.workspace.id,filter,this.controller.signal)
   if(epoch!==this.epoch)return
   if(p.next_cursor&&(this.cursors.has(p.next_cursor)||p.next_cursor===cursor))throw new ApiError('invalid_response','The server repeated a recording page. Refresh to try again.')
   if(cursor)this.cursors.add(cursor)
   const map=new Map((cursor?this.state.page.items:[]).map(r=>[r.account_id+':'+r.id,r]))
   for(const r of p.items)map.set(r.account_id+':'+r.id,r)
   this.publish({...this.state,page:{status:'ready',items:[...map.values()],nextCursor:p.next_cursor,error:null}})
  }catch(error){const e=this.failure(error,epoch);if(e)this.publish({...this.state,page:{...this.state.page,status:'error',error:e}})}
 }
 async loadMore(){if(!this.state.scope||this.state.page.status==='loading'||!this.state.page.nextCursor)return;const cursor=this.state.page.nextCursor;this.publish({...this.state,page:{...this.state.page,status:'loading',error:null}});await this.page(this.epoch,cursor)}
 async open(id:string){this.detailController.abort();this.detailController=new AbortController();const s=this.state.scope,epoch=this.epoch,controller=this.detailController
 this.publish({...this.state,detail:{status:'loading',item:null,error:null}});if(!s||s.workspace.kind!=='business'){this.publish({...this.state,detail:{status:'ready',item:null,error:null}});return}
 try{const item=await this.api.recording(s.workspace.id,id,controller.signal);if(epoch===this.epoch&&!controller.signal.aborted)this.publish({...this.state,detail:{status:'ready',item,error:null}})}
 catch(error){if(controller.signal.aborted)return;const e=this.failure(error,epoch);if(e)this.publish({...this.state,page:{...this.state.page,items:e.status===403||e.status===404?this.state.page.items.filter(r=>r.id!==id):this.state.page.items},detail:{status:'error',item:null,error:e}})}}
 async refresh(){await this.configure(this.state.scope,true)}
 stop(){this.reset()}
}
