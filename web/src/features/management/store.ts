import {ApiError,asApiError,isCancelled} from '../../lib/api.ts'
import type {Workspace} from '../../lib/api.ts'
import {permissions} from './api.ts'
import type {Collection,ManagementApi,Rows,Transfer,Usage} from './api.ts'
export type ManagementScope={accountId:string;workspace:Workspace;view:'people'|'settings'}
type Slot<T>={status:'idle'|'loading'|'ready'|'error';items:T[];next?:string;error:ApiError|null}
type State={scope:ManagementScope|null;pages:{[C in Collection]:Slot<Rows[C]>};transfer:Transfer|null;usage:Usage|null;error:ApiError|null;loading:boolean}
const slot=<T>():Slot<T>=>({status:'idle',items:[],error:null})
const empty=():State=>({scope:null,pages:{members:slot(),invitations:slot(),'reviewer-assignments':slot(),audit:slot()},transfer:null,usage:null,error:null,loading:false})
export class ManagementStore{
 private state=empty();private listeners=new Set<()=>void>();private version=0;private controller=new AbortController();private seen=new Map<Collection,Set<string>>();private loads=new Map<Collection,AbortController>()
 private api:ManagementApi;private expired:()=>void
 constructor(api:ManagementApi,onExpired:()=>void=()=>{}){this.api=api;this.expired=onExpired}
 getSnapshot=()=>this.state
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn)}}
 private publish(update:Partial<State>){this.state={...this.state,...update};this.listeners.forEach(fn=>fn())}
 private failure(error:unknown,version:number){if(version!==this.version||isCancelled(error))return null;const e=asApiError(error);if(e.status===401){this.stop();this.expired();return null}return e}
 async configure(scope:ManagementScope|null){
  this.cancelLoads();this.controller.abort();this.controller=new AbortController();const version=++this.version;this.seen.clear();this.state={...empty(),scope};this.publish({})
  if(!scope)return
  const p=permissions(scope.workspace),tasks:Promise<unknown>[]=[]
  if(p.directory&&(scope.view==='people'||p.admin))tasks.push(this.load('members',version))
  if(scope.view==='people'&&p.admin)tasks.push(this.load('invitations',version),this.load('reviewer-assignments',version))
  if(scope.view==='settings'&&p.admin)tasks.push(this.load('audit',version))
  if(scope.view==='settings'&&scope.workspace.kind==='business'){
   this.publish({loading:true})
   tasks.push(this.api.transfer(scope.workspace.id,this.controller.signal).then(transfer=>{if(version===this.version)this.publish({transfer})}).catch(error=>{if(error instanceof ApiError&&error.status===404)return;const e=this.failure(error,version);if(e)this.publish({error:e})}))
   if(p.usage)tasks.push(this.api.usage(scope.workspace.id,new Date().toISOString().slice(0,7),this.controller.signal).then(usage=>{if(version===this.version)this.publish({usage})}).catch(error=>{const e=this.failure(error,version);if(e)this.publish({error:e})}))
  }
  await Promise.all(tasks);if(version===this.version)this.publish({loading:false})
 }
 private cancelLoads(){for(const request of this.loads.values())request.abort();this.loads.clear()}
 private async load<C extends Collection>(kind:C,version:number,cursor?:string){
  const scope=this.state.scope;if(!scope)return
  this.loads.get(kind)?.abort();const request=new AbortController();this.loads.set(kind,request)
  const current=()=>version===this.version&&this.loads.get(kind)===request&&!request.signal.aborted
  const previous=this.state.pages[kind]
  this.publish({pages:{...this.state.pages,[kind]:{...previous,status:'loading',error:null}}})
  try{
   const page=await this.api.page(scope.workspace.id,kind,cursor,request.signal);if(!current())return
   const seen=this.seen.get(kind)??new Set<string>()
   if(page.next_cursor&&(seen.has(page.next_cursor)||page.next_cursor===cursor))throw new ApiError('invalid_response','This page repeated. Refresh the list.')
   if(cursor)seen.add(cursor);this.seen.set(kind,seen)
   const key=(r:Rows[C])=>'account_id' in r?r.account_id:'reviewer_id' in r?r.reviewer_id+':'+r.subject_id:String(r.id)
   const map=new Map((cursor?previous.items:[]).map(r=>[key(r),r]));for(const r of page.items)map.set(key(r),r)
   this.publish({pages:{...this.state.pages,[kind]:{status:'ready',items:[...map.values()],next:page.next_cursor,error:null}}})
  }catch(error){if(!current())return;const e=this.failure(error,version);if(e)this.publish({pages:{...this.state.pages,[kind]:{...previous,status:'error',error:e}}})}
  finally{if(this.loads.get(kind)===request)this.loads.delete(kind)}
 }
 async more(kind:Collection){const s=this.state.pages[kind];if(s.status==='loading'||!s.next)return;await this.load(kind,this.version,s.next)}
 async refresh(kind:Collection){this.seen.delete(kind);await this.load(kind,this.version)}
 stop(){++this.version;this.cancelLoads();this.controller.abort();this.state=empty();this.listeners.forEach(fn=>fn())}
}
