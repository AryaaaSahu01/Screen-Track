import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ShellController } from './controller'
import { ErrorNotice, LoadingFeedback } from '../components/Feedback'
import { WorkspaceNavigation } from '../features/workspaces/WorkspaceNavigation'
import { CreateWorkspace } from '../features/workspaces/CreateWorkspace'
import { CapturePreview } from '../features/recorder/CapturePreview'
import { ActiveRecording, RecorderPanel } from '../features/recorder/RecorderPanel'
import { recorderService } from '../features/recorder/service'
import '../features/recorder/recorder.css'
import { useRetryDelay } from '../lib/useRetryDelay'

function Brand() {
  return <div className="brand" translate="no"><svg viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="22" height="16" rx="3" /><path d="M10 25h8M14 20v5m-5-13 3 3 7-7" /></svg><span>Screen-Track</span></div>
}

export function ApplicationShell() {
  const [controller] = useState(() => new ShellController())
  const session = useSyncExternalStore(controller.session.subscribe, controller.session.getSnapshot)
  const workspaces = useSyncExternalStore(controller.workspaces.subscribe, controller.workspaces.getSnapshot)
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
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="app-header"><Brand />
        {session.status === 'signed_in' && <div className="account-controls">
          <div className="account-identity"><span className="account-name">{session.user.display_name || session.user.email}</span><span className="muted account-email">{session.user.email}</span></div>
          {session.user.elevated ? <span className="session-label">Identity confirmed</span> : <button type="button" className="text-button" disabled={stepUpPending || stepUpWait > 0} onClick={stepUp}>{stepUpPending ? 'Opening sign-in…' : 'Confirm identity'}</button>}
          <button type="button" className="secondary" onClick={() => { void recorderService.stop().then(() => controller.session.logout()) }}>Sign out</button>
        </div>}
      </header>
      <ActiveRecording />
      {session.status !== 'signed_in' ? <main id="main-content" className="session-main" tabIndex={-1}>
        {session.status === 'checking' ? <div className="session-card"><LoadingFeedback>{session.operation === 'logout' ? 'Signing out…' : 'Checking your session…'}</LoadingFeedback></div>
          : session.status === 'signed_out' ? <section className="session-card" aria-labelledby="sign-in-heading">
            <h1 id="sign-in-heading">Your workspaces, ready when you are.</h1>
            <p className="muted">Sign in to open your workspaces and choose a screen to preview.</p>
            {session.reason !== 'initial' && <p role="status">{session.reason === 'expired' ? 'Your session has expired. Sign in to continue.' : 'You have signed out.'}</p>}
            <button type="button" onClick={() => controller.session.login()}>Sign in</button>
            <p className="session-footnote">Recordings are encrypted on this device. Personal recordings stay local; company uploads require authorization.</p>
          </section> : <section className="session-card" aria-labelledby="service-heading">
            <h1 id="service-heading">{session.operation === 'logout' ? 'Sign-out could not be confirmed' : 'We couldn’t check your session'}</h1>
            <p className="muted">{session.operation === 'logout' ? 'Your workspace has been cleared from this screen. Retry to confirm that your session has ended.' : 'Check your connection and try again. Your account has not been signed out.'}</p>
            <ErrorNotice error={session.error} onRetry={() => void (session.operation === 'logout' ? controller.session.logout() : controller.session.restore())} retryLabel={session.operation === 'logout' ? 'Retry sign out' : 'Check session again'} />
            {session.operation === 'logout' && <button type="button" className="text-button" onClick={() => void controller.session.restore()}>Check session instead</button>}
          </section>}
      </main> : <>
        {session.actionError && <div className="account-feedback"><ErrorNotice error={session.actionError} onRetry={stepUp} pending={stepUpPending} retryLabel="Retry identity confirmation" /></div>}
        <div className="workspace-layout">
          <WorkspaceNavigation state={workspaces} store={controller.workspaces} onStepUp={stepUp} stepUpPending={stepUpPending} />
          <main id="main-content" className="workspace-content" tabIndex={-1}>
            {workspaces.notice && <p className="feedback success-notice" role="status">{workspaces.notice}</p>}
            {workspaces.creation.view ? <CreateWorkspace state={workspaces.creation} store={controller.workspaces} onStepUp={stepUp} stepUpPending={stepUpPending} onCancel={() => { controller.workspaces.closeCreate(); document.getElementById('new-workspace')?.focus() }} />
              : selection.status === 'ready' ? <>
                <div className="content-heading workspace-heading"><div><h1 ref={heading} tabIndex={-1}>{selection.workspace.name}</h1><p className="muted">{selection.workspace.kind === 'personal' ? 'Personal workspace' : 'Business workspace'} <span aria-hidden="true">·</span> {selection.workspace.time_zone}</p></div><span className="role-badge">{selection.workspace.role}</span></div>
                <RecorderPanel workspace={selection.workspace} onStepUp={stepUp} elevated={session.user.elevated}>
                  <CapturePreview key={`${session.user.id}:${selection.workspace.id}`} onPhaseChange={onPreviewPhase} recordingStream={recording.stream} />
                </RecorderPanel>
              </> : selection.status === 'loading' ? <LoadingFeedback>Opening workspace…</LoadingFeedback>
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
