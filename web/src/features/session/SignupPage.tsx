import {useEffect,useRef} from 'react'
import {accountNavigationURL} from '../../lib/accountNavigation'
import {registrationPreviewHTML} from './registrationPreview.generated'

export function Signup({onBack}:{onBack:()=>void}){
 const heading=useRef<HTMLHeadingElement>(null)
 useEffect(()=>{heading.current?.focus()},[])
 return <section className="session-card signup-card" aria-labelledby="signup-heading">
  <h1 id="signup-heading" tabIndex={-1} ref={heading}>Create your account</h1>
  {/* Trusted, build-generated provider-theme fragment. It has no enabled fields,
      action, field state or credential API. Live registration belongs to Keycloak. */}
  <div onSubmit={event=>event.preventDefault()} dangerouslySetInnerHTML={{__html:registrationPreviewHTML}} />
  <p className="signup-signin">Already have an account? <a href={accountNavigationURL('/api/v1/auth/login')}>Sign in</a></p>
  <a className="auth-back" href="/" onClick={event=>{if(event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){event.preventDefault();onBack()}}}>Back to sign in</a>
 </section>
}
