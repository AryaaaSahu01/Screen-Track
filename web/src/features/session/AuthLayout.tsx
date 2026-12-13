import type {ReactNode} from 'react'
import {Brand} from '../../components/Brand'

export function AuthLayout({children}:{children:ReactNode}){
 return <main id="main-content" className="auth-layout" tabIndex={-1}>
  <div className="auth-brand"><Brand /></div>
  <div className="auth-content">{children}</div>
 </main>
}
