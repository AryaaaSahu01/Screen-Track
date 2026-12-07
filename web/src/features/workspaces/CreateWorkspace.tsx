import { useEffect, useRef } from 'react'
import type { CreationState, WorkspaceStore } from './workspaces'
import { ErrorNotice } from '../../components/Feedback'
import { useRetryDelay } from '../../lib/useRetryDelay'

export function CreateWorkspace({ state, store, onStepUp, stepUpPending, onCancel }: {
  state: CreationState; store: WorkspaceStore; onStepUp: () => void; stepUpPending: boolean; onCancel: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const name = useRef<HTMLInputElement>(null)
  const zone = useRef<HTMLInputElement>(null)
  const wait = useRetryDelay(state.error?.retryAt)
  const pending = state.status === 'pending' || stepUpPending
  useEffect(() => { heading.current?.focus() }, [])
  useEffect(() => {
    if (state.fields.name) name.current?.focus()
    else if (state.fields.time_zone) zone.current?.focus()
  }, [state.fields])
  return (
    <section className="creation-view" aria-labelledby="create-heading">
      <div className="content-heading"><h1 id="create-heading" ref={heading} tabIndex={-1}>New business workspace</h1>
        <p className="muted">Give your shared workspace a name and a local time zone.</p>
      </div>
      {state.resumed && <p className="feedback" role="status">Your previous request is ready to retry. The same request will be used to avoid creating a duplicate.</p>}
      <form noValidate onSubmit={event => { event.preventDefault(); void store.submit() }} className="workspace-form" aria-busy={pending}>
        <div className="field"><label htmlFor="workspace-name">Workspace name</label>
          <input id="workspace-name" ref={name} name="name" autoComplete="organization" value={state.name} disabled={pending} aria-invalid={!!state.fields.name} aria-describedby={`name-hint${state.fields.name ? ' name-error' : ''}`} onChange={event => store.setDraft(event.target.value, state.time_zone)} />
          <p id="name-hint" className="field-hint">1–120 characters. You can use your team or business name.</p>
          {state.fields.name && <p id="name-error" className="field-error" role="alert">{state.fields.name}</p>}
        </div>
        <div className="field"><label htmlFor="workspace-zone">Time zone</label>
          <input id="workspace-zone" ref={zone} name="time_zone" list="time-zones" autoComplete="off" spellCheck={false} value={state.time_zone} disabled={pending} aria-invalid={!!state.fields.time_zone} aria-describedby={`zone-hint${state.fields.time_zone ? ' zone-error' : ''}`} onChange={event => store.setDraft(state.name, event.target.value)} />
          <datalist id="time-zones"><option value="UTC" /><option value="Asia/Kolkata" /><option value="America/New_York" /><option value="America/Los_Angeles" /><option value="Europe/London" /><option value="Europe/Berlin" /><option value="Australia/Sydney" /></datalist>
          <p id="zone-hint" className="field-hint">An IANA time zone, such as Asia/Kolkata, or UTC.</p>
          {state.fields.time_zone && <p id="zone-error" className="field-error" role="alert">{state.fields.time_zone}</p>}
        </div>
        {state.error && <ErrorNotice error={state.error} onStepUp={onStepUp} pending={stepUpPending} />}
        <div className="actions form-actions">
          <button type="submit" disabled={pending || wait > 0}>{state.status === 'pending' ? 'Creating workspace…' : state.status === 'error' && state.error ? 'Retry creation' : 'Create workspace'}</button>
          <button type="button" className="secondary" disabled={pending} onClick={onCancel}>Cancel</button>
        </div>
        <p className="field-hint">You will be the owner. Workspace access is enforced by the server.</p>
      </form>
    </section>
  )
}
