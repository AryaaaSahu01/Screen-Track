import {ApiError,asApiError} from '../../lib/api.ts'
import {accountNavigationURL} from '../../lib/accountNavigation.ts'
import type {AuthOptions,ScreenTrackApi} from '../../lib/api.ts'

export type SignupState = {
 status:'loading'|'ready'|'submitting'|'redirecting'|'unavailable'|'error'
 options:AuthOptions|null
 error:ApiError|null
 operation:'options'|'register'|'google'
}
export class SignupStore {
 private state:SignupState={status:'loading',options:null,error:null,operation:'options'}
 private listeners=new Set<()=>void>()
 private request:AbortController|null=null
 private version=0
 private api:Pick<ScreenTrackApi,'authOptions'|'register'|'google'>
 private navigate:(url:string)=>void
 private now:()=>number
 constructor(api:Pick<ScreenTrackApi,'authOptions'|'register'|'google'>,options:{navigate?:(url:string)=>void;now?:()=>number}={}){
  this.api=api;this.navigate=options.navigate??(url=>window.location.assign(accountNavigationURL(url)));this.now=options.now??Date.now
 }
 getSnapshot=():SignupState=>this.state
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn)}}
 private publish(state:SignupState){this.state=state;for(const fn of this.listeners)fn()}
 private blocked(){return this.request!==null||(this.state.error?.retryAt??0)>this.now()||this.state.status==='redirecting'}
 private begin(){this.request=new AbortController();return {version:++this.version,signal:this.request.signal}}
 private current(version:number){return version===this.version}
 private problem(cause:unknown){
  const error=asApiError(cause)
  return error.status===404?new ApiError('not_found','Signup is not available on this server yet. You can still sign in.',{status:error.status,code:error.code,requestId:error.requestId,retryAt:error.retryAt}):error
 }
 async load():Promise<void>{
  if(this.blocked())return
  const {version,signal}=this.begin()
  this.publish({status:'loading',options:null,error:null,operation:'options'})
  try{
   const options=await this.api.authOptions(signal)
   if(this.current(version))this.publish({status:options.email_signup_enabled||options.google_signup_enabled?'ready':'unavailable',options,error:null,operation:'options'})
  }catch(cause){if(this.current(version)){const error=this.problem(cause);this.publish({status:error.status===404||error.code==='signup_unavailable'||error.code==='google_auth_unavailable'?'unavailable':'error',options:null,error,operation:'options'})}}
  finally{if(this.current(version))this.request=null}
 }
 async register():Promise<void>{return this.submit('register')}
 async google():Promise<void>{return this.submit('google')}
 private async submit(method:'register'|'google'):Promise<void>{
  const enabled=method==='register'?this.state.options?.email_signup_enabled:this.state.options?.google_signup_enabled
  if(this.blocked()||!enabled||this.state.status==='unavailable')return
  const {version,signal}=this.begin()
  this.publish({...this.state,status:'submitting',error:null,operation:method})
  try{
   const {authorization_url}=await this.api[method](signal)
   if(!this.current(version))return
   this.publish({...this.state,status:'redirecting'})
   this.navigate(authorization_url)
  }catch(cause){
   if(this.current(version)){
    const error=this.problem(cause)
    const unavailable=error.status===404||error.code==='signup_unavailable'||error.code==='google_auth_unavailable'
    this.publish({...this.state,status:unavailable?'unavailable':'error',options:unavailable?null:this.state.options,error})
   }
  }finally{if(this.current(version))this.request=null}
 }
 cancel(){
  if(!this.request)return
  this.stop()
  this.publish({...this.state,status:this.state.options&&(this.state.options.email_signup_enabled||this.state.options.google_signup_enabled)?'ready':'unavailable',error:null})
 }
 stop(){++this.version;this.request?.abort();this.request=null}
}
