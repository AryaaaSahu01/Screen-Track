import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import {createApi} from '../../lib/api'
import {accountNavigationURL} from '../../lib/accountNavigation'
import {useRetryDelay} from '../../lib/useRetryDelay'
import {SignupStore} from './signup'
import {registrationPreviewHTML} from './registrationPreview.generated'

export function Signup({onBack}:{onBack:()=>void}){
 const heading=useRef<HTMLHeadingElement>(null)
 const [store]=useState(()=>new SignupStore(createApi()))
 const state=useSyncExternalStore(store.subscribe,store.getSnapshot)
 const wait=useRetryDelay(state.error?.retryAt)
 useEffect(()=>{
  let mounted=true;heading.current?.focus()
  void(async()=>{await store.load();if(mounted&&store.getSnapshot().status==='ready'&&store.getSnapshot().options?.email_signup_enabled)await store.register()})()
  return()=>{mounted=false;store.stop()}
 },[store])
 const pending=state.status==='submitting'||state.status==='redirecting'
 const preview=!state.options?.email_signup_enabled&&!pending&&state.status!=='loading'&&state.status!=='error'
 const retry=()=>void(state.status==='unavailable'||state.operation==='options'?store.load():state.operation==='google'?store.google():store.register())
 return <section className="session-card signup-card" aria-labelledby="signup-heading">
  <h1 id="signup-heading" tabIndex={-1} ref={heading}>Create your account</h1>
  {preview?<div onSubmit={event=>event.preventDefault()} dangerouslySetInnerHTML={{__html:registrationPreviewHTML}} />:<p className="auth-status" role={state.status==='error'?'alert':'status'}>{state.status==='loading'?'Checking account creation…':pending?'Opening secure account creation…':state.status==='error'?state.error?.message:'Continue to the secure provider to create your account.'}{wait>0&&` Try again in ${wait} seconds.`}</p>}
  {!pending&&state.status==='ready'&&state.options?.email_signup_enabled&&<button type="button" disabled={wait>0} onClick={()=>void store.register()}>Sign Up</button>}
  {(state.status==='error'||state.status==='unavailable')&&<button type="button" className="text-button" disabled={wait>0} onClick={retry}>{state.status==='unavailable'||state.operation==='options'?'Check availability again':'Try again'}</button>}
  <div className="auth-google"><button type="button" className="secondary" disabled={!state.options?.google_signup_enabled||pending||wait>0} aria-describedby="signup-google-status" onClick={()=>void store.google()}>Continue with Google</button><p id="signup-google-status" className="auth-status">{!state.options?.google_signup_enabled?'Google signup is not available right now.':''}</p></div>
  {state.status==='submitting'&&<button type="button" className="text-button" onClick={()=>store.cancel()}>Cancel</button>}
  <p className="signup-signin">Already have an account? <a href={accountNavigationURL('/api/v1/auth/login')} onClick={()=>store.stop()}>Sign in</a></p>
  <a className="auth-back" href="/" onClick={event=>{if(event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){event.preventDefault();store.stop();onBack()}}}>Back to sign in</a>
 </section>
}
