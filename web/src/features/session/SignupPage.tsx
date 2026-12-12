import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import {createApi} from '../../lib/api'
import {useRetryDelay} from '../../lib/useRetryDelay'
import {ErrorNotice,LoadingFeedback} from '../../components/Feedback'
import {SignupStore} from './signup'

export function Signup(){
 const [store]=useState(()=>new SignupStore(createApi()))
 const state=useSyncExternalStore(store.subscribe,store.getSnapshot)
 const heading=useRef<HTMLHeadingElement>(null)
 const wait=useRetryDelay(state.error?.retryAt)
 useEffect(()=>{heading.current?.focus();void store.load();return()=>store.stop()},[store])
 const pending=state.status==='submitting'||state.status==='redirecting'
 const ready=!!state.options?.email_signup_enabled&&state.status!=='loading'&&state.status!=='unavailable'
 const retry=()=>void(state.operation==='register'&&state.error?.code!=='signup_unavailable'?store.register():store.load())
 return <section className="session-card signup-card" aria-labelledby="signup-heading">
  <h1 id="signup-heading" tabIndex={-1} ref={heading}>Create your account</h1>
  <div className="signup-methods">
   <button type="button" className="secondary" disabled aria-describedby="google-signup-note">Continue with Google</button>
   <p className="muted signup-note" id="google-signup-note">Google signup is not available yet.</p>
  </div>
  <div className="signup-methods">
   <p id="email-signup-note" className="muted" role="status">{state.status==='loading'?'Checking email signup availability…':state.status==='unavailable'?'Email signup is not available right now. You can still sign in.':!state.options?'We couldn’t check email signup availability. Try again or sign in.':'Use email to create your account.'}</p>
   <button type="button" disabled={!ready||pending||wait>0} aria-busy={pending} aria-describedby="email-signup-note" onClick={()=>void store.register()}>{pending?'Opening email signup…':'Continue with email'}</button>
   {pending&&<><LoadingFeedback>Opening secure account creation…</LoadingFeedback>{state.status==='submitting'&&<button type="button" className="text-button" onClick={()=>store.cancel()}>Cancel</button>}</>}
  </div>
  {state.error?<ErrorNotice error={state.error} onRetry={retry} retryLabel={state.operation==='register'&&state.error.code!=='signup_unavailable'?'Try email signup again':'Check availability again'}/>:state.status==='unavailable'&&<button type="button" className="text-button" onClick={()=>void store.load()}>Check availability again</button>}
  <p className="signup-signin">Already have an account? <a href="/api/v1/auth/login" onClick={()=>store.cancel()}>Sign in</a></p>
 </section>
}
