import {useEffect,useState,useSyncExternalStore} from 'react'
import {createApi} from '../../lib/api'
import {useRetryDelay} from '../../lib/useRetryDelay'
import {SignupStore} from './signup'

export function GoogleSignIn(){
 const [store]=useState(()=>new SignupStore(createApi()))
 const state=useSyncExternalStore(store.subscribe,store.getSnapshot)
 const wait=useRetryDelay(state.error?.retryAt)
 useEffect(()=>{void store.load();return()=>store.stop()},[store])
 const pending=state.status==='submitting'||state.status==='redirecting'
 return <div className="auth-google">
  <button type="button" className="secondary" disabled={!state.options?.google_signup_enabled||pending||wait>0} aria-busy={pending} aria-describedby="google-entry-status" onClick={()=>void store.google()}>{pending?'Opening Google…':'Continue with Google'}</button>
  <p id="google-entry-status" className="auth-status" role={state.status==='error'?'alert':'status'}>{state.status==='loading'?'Checking Google sign-in…':state.status==='error'?state.error?.message:pending?'Continue with the configured provider.':!state.options?.google_signup_enabled?'Google sign-in is not available right now.':''}{wait>0&&` Try again in ${wait} seconds.`}</p>
  {(state.status==='error'||state.error)&&<button type="button" className="text-button" disabled={wait>0} onClick={()=>void store.load()}>Check Google availability again</button>}
  {state.status==='submitting'&&<button type="button" className="text-button" onClick={()=>store.cancel()}>Cancel Google sign-in</button>}
 </div>
}
