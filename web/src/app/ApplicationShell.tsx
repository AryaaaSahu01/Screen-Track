import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ManagementView,JoinWorkspace } from '../features/management/ManagementView'
import type { Workspace } from '../lib/api'
import { Signup } from '../features/session/SignupPage'
import {AuthLayout} from '../features/session/AuthLayout'
import {GoogleSignIn} from '../features/session/GoogleSignIn'
import {Brand} from '../components/Brand'
import { ShellController } from './controller'
import { NavigationStore } from './navigation'
import { ThemeStore } from './theme'
import { availableStorage } from '../lib/storage'
import { RecordingTotals } from '../features/history/RecordingTotals'
import { RecordingHistory } from '../features/history/RecordingHistory'

import { ErrorNotice, LoadingFeedback } from '../components/Feedback'
import { WorkspaceNavigation } from '../features/workspaces/WorkspaceNavigation'
import { CreateWorkspace } from '../features/workspaces/CreateWorkspace'
import { CapturePreview } from '../features/recorder/CapturePreview'
import { ActiveRecording, RecorderPanel } from '../features/recorder/RecorderPanel'
import { recorderService } from '../features/recorder/service'
import '../features/recorder/recorder.css'
import { useRetryDelay } from '../lib/useRetryDelay'



export function ApplicationShell() {
  const [controller] = useState(() => new ShellController())
  const [navigation] = useState(() => new NavigationStore())
  const [theme] = useState(() => new ThemeStore(availableStorage('localStorage'), window.matchMedia('(prefers-color-scheme: dark)')))
  const route = useSyncExternalStore(navigation.subscribe,navigation.getSnapshot)
  const themeState = useSyncExternalStore(theme.subscribe,theme.getSnapshot)
  const [online,setOnline] = useState(()=>navigator.onLine)
  const [authInterrupted,setAuthInterrupted]=useState(()=>new URL(window.location.href).searchParams.get('account_error')==='interrupted')
  useEffect(()=>{const url=new URL(window.location.href);if(url.searchParams.has('account_error')){url.searchParams.delete('account_error');window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash)}},[])
  const previousAccount = useRef<string|null>(null),createdHandled=useRef(false),requestedWorkspace=useRef('')
  const expire=useCallback(()=>controller.session.expire(),[controller])
  useEffect(()=>{document.documentElement.dataset.theme=themeState.resolved},[themeState.resolved])
  useEffect(()=>{navigation.start();theme.start();const changed=()=>setOnline(navigator.onLine);window.addEventListener('online',changed);window.addEventListener('offline',changed);return()=>{window.removeEventListener('online',changed);window.removeEventListener('offline',changed);navigation.stop();theme.stop()}},[navigation,theme])
  const session = useSyncExternalStore(controller.session.subscribe, controller.session.getSnapshot)
  const workspaces = useSyncExternalStore(controller.workspaces.subscribe, controller.workspaces.getSnapshot)
  useEffect(()=>{
    if(session.status!=='signed_in')return
    if(route.view==='signup'){navigation.navigate({...route,view:'overview'},true);return}
    const account=session.user.id
    if(previousAccount.current&&previousAccount.current!==account){
      previousAccount.current=account;requestedWorkspace.current='';navigation.navigate({...navigation.getSnapshot(),workspace:null,recording:null,date:null,month:null,query:'',invalid:null},true);return
    }
    previousAccount.current=account
    if(workspaces.accountId!==account||route.invalid)return
    if(workspaces.creation.status!=='success')createdHandled.current=false
    if(workspaces.creation.status==='success'&&!createdHandled.current&&workspaces.selection.status!=='none'){
      const createdId=workspaces.selection.status==='ready'?workspaces.selection.workspace.id:workspaces.selection.id
      createdHandled.current=true;navigation.navigate({...navigation.getSnapshot(),workspace:createdId,view:'overview',recording:null,date:null,month:null,query:'',invalid:null});return
    }
    if(workspaces.creation.view||workspaces.list.status!=='ready')return
    const selected=workspaces.selection.status==='ready'?workspaces.selection.workspace.id:workspaces.selection.status==='none'?null:workspaces.selection.id
    if(route.workspace&&selected!==route.workspace){
      const request=account+':'+route.workspace
      if(requestedWorkspace.current!==request){requestedWorkspace.current=request;void controller.workspaces.select(route.workspace,false)}
    }else if(!route.workspace&&workspaces.selection.status==='ready')navigation.navigate({...route,workspace:workspaces.selection.workspace.id},true)
    else if(selected===route.workspace)requestedWorkspace.current=''
  },[session,workspaces,route,controller,navigation])
  useEffect(()=>{if(route.view||route.recording)heading.current?.focus()},[route.view,route.recording])
  const stepUpWait = useRetryDelay(session.status === 'signed_in' ? session.actionError?.retryAt : null)
  const heading = useRef<HTMLHeadingElement>(null)
  const previewPhase = useRef({ phase: 'idle', changedAt: 0 })
  const onPreviewPhase = useCallback((phase: 'idle' | 'choosing' | 'previewing') => { previewPhase.current = { phase, changedAt: Date.now() } }, [])

  useEffect(() => {
    const stopRecorderExpiry = recorderService.onExpired(() => controller.session.expire())
    const observe = () => recorderService.observeSession(controller.session.getSnapshot())
    const stopRecordingEvents = controller.session.subscribe(observe)
    observe()
    const refresh = (force = false) => {
      const state = controller.session.getSnapshot()
      if (!force && (document.visibilityState !== 'visible' || state.status === 'checking')) return
      const preview = previewPhase.current
      const capture = recorderService.getSnapshot()
      const pickerReturning = capture.choosing || preview.phase === 'choosing' || (!capture.active && preview.phase === 'previewing' && Date.now() - preview.changedAt < 1000)
      if (!force && (pickerReturning || controller.workspaces.getSnapshot().creation.status === 'pending' || (state.status === 'signed_in' && state.elevation === 'pending'))) return
      void controller.session.restore()
    }
    const focus = () => refresh()
    const visible = () => refresh()
    const stopSessionEvents = controller.listenForSessionChanges(() => refresh(true))
    void controller.session.restore()
    const pageshow = (event: PageTransitionEvent) => { if (event.persisted) refresh(true) }
    const beforeunload = (event: BeforeUnloadEvent) => {
      const creation = controller.workspaces.getSnapshot().creation
      if (recorderService.getSnapshot().active) { event.preventDefault(); event.returnValue = '' }
      if (creation.view && creation.status === 'idle' && !creation.resumed && creation.name.trim()) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('pageshow', pageshow)
    window.addEventListener('beforeunload', beforeunload)
    return () => {
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visible)
      stopSessionEvents()
      stopRecordingEvents()
      stopRecorderExpiry()
      window.removeEventListener('pageshow', pageshow)
      window.removeEventListener('beforeunload', beforeunload)
      controller.stop()
    }
  }, [controller])
  useEffect(() => {
    if (!workspaces.creation.view && workspaces.selection.status !== 'none' && workspaces.selection.focus && workspaces.selection.status !== 'loading') heading.current?.focus()
  }, [workspaces.selection, workspaces.creation.view])

  const stepUp = () => { void recorderService.stop().then(() => controller.session.stepUp()) }
  const stepUpPending = session.status === 'signed_in' && session.elevation === 'pending'
  const recording = useSyncExternalStore(recorderService.subscribe, recorderService.getSnapshot)
  const selection = workspaces.selection
  const refreshManagement = async () => {
    const before=controller.session.getSnapshot(),selected=navigation.getSnapshot().workspace
    if(before.status!=='signed_in')return
    await controller.workspaces.reload()
    const after=controller.session.getSnapshot(),state=controller.workspaces.getSnapshot()
    if(after.status!=='signed_in'||after.user.id!==before.user.id||state.list.status!=='ready')return
    if(selected&&!state.list.items.some(w=>w.id===selected)){
      const personal=state.list.items.find(w=>w.kind==='personal')
      navigation.navigate({...navigation.getSnapshot(),view:'overview',workspace:personal?.id??null,recording:null,date:null,month:null,query:'',invalid:null},true)
      if(personal)await controller.workspaces.select(personal.id)
    }
  }
  const leaveManagement = async () => {
    navigation.navigate({...navigation.getSnapshot(),view:'overview',workspace:null,recording:null,date:null,month:null,query:'',invalid:null},true)
    await controller.workspaces.reload()
    const current=controller.session.getSnapshot()
    if(current.status!=='signed_in'||session.status!=='signed_in'||current.user.id!==session.user.id)return
    const personal=controller.workspaces.getSnapshot().list.items.find(w=>w.kind==='personal')
    if(personal)await controller.workspaces.select(personal.id)
  }
  const joined = async (workspace:Workspace) => {
    const pinned=session.status==='signed_in'?session.user.id:null
    await controller.workspaces.reload()
    const current=controller.session.getSnapshot()
    if(!pinned||current.status!=='signed_in'||current.user.id!==pinned)return
    await controller.workspaces.select(workspace.id)
    navigation.navigate({...navigation.getSnapshot(),view:'overview',workspace:workspace.id,recording:null,date:null,month:null,query:'',invalid:null})
  }
  const workspaceRoute=route.view==='signup'?{...route,view:'overview' as const}:route
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      {session.status==='signed_in'&&<header className="app-header"><Brand />
        {session.status === 'signed_in' && <div className="account-controls">
          <div className="account-identity"><span className="account-name">{session.user.display_name || session.user.email}</span><span className="muted account-email">{session.user.email}</span></div>
          {session.user.elevated ? <span className="session-label">Identity confirmed</span> : <button type="button" className="text-button" disabled={stepUpPending || stepUpWait > 0} onClick={stepUp}>{stepUpPending ? 'Opening sign-in…' : 'Confirm identity'}</button>}
          <button type="button" className="secondary" onClick={() => { void recorderService.stop().then(() => controller.session.logout()) }}>Sign out</button>
        </div>}
      </header>}
      <ActiveRecording />
      {session.status==='signed_in'&&!online&&<p className="connectivity-hint" role="status">This browser reports no connection. Local recording is available; server availability is checked separately.</p>}
      {session.status !== 'signed_in' ? <AuthLayout>
        {authInterrupted&&<p className="account-recovery" role="status">Sign-in could not be completed. Choose Sign in to try again when you’re ready.</p>}
        {session.status === 'checking' ? <div className="session-card"><LoadingFeedback>{session.operation === 'logout' ? 'Signing out…' : 'Checking your session…'}</LoadingFeedback></div>
          : session.status === 'signed_out' ? route.view==='signup'?<Signup onBack={()=>navigation.navigate({...route,view:'overview'})}/>:<section className="session-card" aria-labelledby="sign-in-heading">
            <h1 id="sign-in-heading" ref={heading} tabIndex={-1}>Sign in to your account</h1>
            {session.reason !== 'initial' && <p role="status">{session.reason === 'expired' ? 'Your session has expired. Sign in to continue.' : 'You have signed out.'}</p>}
            <button type="button" onClick={() => controller.session.login()}>Sign in</button>
            <GoogleSignIn />
            <p><a href="/signup" onClick={event=>{if(event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){event.preventDefault();navigation.navigate({...route,view:'signup',workspace:null,recording:null,date:null,month:null,query:'',invalid:null})}}}>Create account</a></p>
          </section> : <section className="session-card" aria-labelledby="service-heading">
            <h1 id="service-heading">{session.operation === 'logout' ? 'Sign-out could not be confirmed' : 'We couldn’t check your session'}</h1>
            <p className="muted">{session.operation === 'logout' ? 'Your workspace has been cleared from this screen. Retry to confirm that your session has ended.' : 'Check your connection and try again. Your account has not been signed out.'}</p>
            <ErrorNotice error={session.error} onRetry={() => void (session.operation === 'logout' ? controller.session.logout() : controller.session.restore())} retryLabel={session.operation === 'logout' ? 'Retry sign out' : 'Check session again'} />
            {session.operation === 'logout' && <button type="button" className="text-button" onClick={() => void controller.session.restore()}>Check session instead</button>}
          </section>}
      </AuthLayout> : <>
        {authInterrupted&&<div className="account-feedback"><p role="status">Identity confirmation could not be completed. Your existing account is unchanged.</p><button type="button" className="text-button" onClick={()=>setAuthInterrupted(false)}>Dismiss</button></div>}
        {session.actionError && <div className="account-feedback"><ErrorNotice error={session.actionError} onRetry={stepUp} pending={stepUpPending} retryLabel="Retry identity confirmation" /></div>}
        <div className="workspace-layout">
          <WorkspaceNavigation state={workspaces} store={controller.workspaces} onStepUp={stepUp} stepUpPending={stepUpPending} route={workspaceRoute} navigation={navigation} theme={theme} preference={themeState.preference}/>
          <main id="main-content" className="workspace-content" tabIndex={-1}>
            {workspaces.notice && <p className="feedback success-notice" role="status">{workspaces.notice}</p>}
            {workspaces.creation.view ? <CreateWorkspace state={workspaces.creation} store={controller.workspaces} onStepUp={stepUp} stepUpPending={stepUpPending} onCancel={() => { controller.workspaces.closeCreate(); document.getElementById('workspace-select')?.focus() }} />
              : route.invalid ? <section className="content-state"><h1 ref={heading} tabIndex={-1}>Page unavailable</h1><p>{route.invalid}</p><button type="button" onClick={()=>navigation.navigate({...route,view:'overview',workspace:null,recording:null,date:null,month:null,query:'',invalid:null})}>Open overview</button></section>
              : workspaceRoute.view==='join'?<JoinWorkspace key={session.user.id} onAccepted={joined} onExpired={expire} onCancel={()=>{navigation.navigate({...route,view:'overview'});setTimeout(()=>document.getElementById('workspace-select')?.focus(),0)}}/>
              : selection.status === 'ready'&&(!route.workspace||route.workspace===selection.workspace.id) ? <>
                {!route.recording&&<div className="content-heading workspace-heading"><div><h1 ref={heading} tabIndex={-1}>{workspaceRoute.view.charAt(0).toUpperCase()+workspaceRoute.view.slice(1)}</h1><p className="muted">{selection.workspace.name} · {selection.workspace.kind==='personal'?'Personal workspace':'Business workspace'} · {selection.workspace.time_zone}</p></div><span className="role-badge">{selection.workspace.role}</span></div>}
                {(route.view!=='overview'||route.recording)&&recording.error&&<p className="field-error" role="alert">{recording.error}</p>}
                {workspaceRoute.view==='people'||workspaceRoute.view==='settings'?<ManagementView key={session.user.id+':'+selection.workspace.id+':'+selection.workspace.role+':'+route.view} user={session.user} workspace={selection.workspace} view={workspaceRoute.view} onExpired={expire} onStepUp={stepUp} onChanged={refreshManagement} onGone={leaveManagement} theme={theme} preference={themeState.preference}/>:<RecordingHistory key={session.user.id+':'+selection.workspace.id} accountId={session.user.id} workspace={selection.workspace} route={workspaceRoute} navigation={navigation} onExpired={expire}>
                  {workspaceRoute.view==='overview'&&<><RecordingTotals accountId={session.user.id} authority={selection.workspace.role} onExpired={expire}/><RecorderPanel workspace={selection.workspace} onStepUp={stepUp} elevated={session.user.elevated}><CapturePreview key={session.user.id+':'+selection.workspace.id} onPhaseChange={onPreviewPhase} recordingStream={recording.stream}/></RecorderPanel></>}
                </RecordingHistory>}
              </> : selection.status === 'ready'||selection.status === 'loading' ? <LoadingFeedback>Opening workspace…</LoadingFeedback>
                : selection.status === 'error' ? <section className="content-state"><h1 ref={heading} tabIndex={-1}>{selection.error.status === 403 ? 'Workspace access denied' : selection.error.status === 404 ? 'Workspace unavailable' : 'Couldn’t open workspace'}</h1><ErrorNotice error={selection.error} onRetry={() => void controller.workspaces.select(selection.id)} onStepUp={stepUp} pending={stepUpPending} /><p className="muted">Choose another workspace or refresh your workspace list.</p></section>
                  : workspaces.list.status === 'loading' || workspaces.list.status === 'idle' ? <LoadingFeedback>Getting your workspaces ready…</LoadingFeedback>
                    : workspaces.list.status === 'error' ? <section className="content-state"><h1>Workspaces could not be loaded</h1><p className="muted">Use the retry control in Workspaces to try again.</p></section>
                      : <section className="content-state"><h1>{workspaces.list.items.length ? 'Choose a workspace' : 'Create your first workspace'}</h1><p className="muted">{workspaces.list.items.length ? 'Select a workspace to open its screen preview.' : 'Create a business workspace to keep your team’s work together.'}</p>{!workspaces.list.items.length && <button type="button" onClick={() => controller.workspaces.beginCreate()}>New workspace</button>}</section>}
          </main>
        </div>
      </>}
    </div>
  )
}
