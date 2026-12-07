import type { WorkspaceState, WorkspaceStore } from './workspaces'
import { ErrorNotice, LoadingFeedback } from '../../components/Feedback'

export function WorkspaceNavigation({ state, store, onStepUp, stepUpPending }: {
  state: WorkspaceState; store: WorkspaceStore; onStepUp: () => void; stepUpPending: boolean
}) {
  const selected = state.selection.status === 'ready' ? state.selection.workspace.id
    : state.selection.status === 'none' ? null : state.selection.id
  return (
    <aside className="workspace-sidebar" aria-labelledby="workspaces-heading">
      <div className="sidebar-title"><h2 id="workspaces-heading">Workspaces</h2>
        <button type="button" className="text-button" disabled={state.list.status === 'loading' || state.creation.status === 'pending'} onClick={() => void store.reload()}>Refresh</button>
      </div>
      <button id="new-workspace" type="button" className="new-workspace secondary" aria-current={state.creation.view ? 'page' : undefined} disabled={state.creation.status === 'pending'} onClick={() => store.beginCreate()}>
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
        New workspace
      </button>
      {state.list.status === 'loading' && <LoadingFeedback>Loading workspaces…</LoadingFeedback>}
      {state.list.status === 'error' && state.list.error && <ErrorNotice error={state.list.error} onRetry={() => void store.reload()} onStepUp={onStepUp} pending={stepUpPending} />}
      {state.list.status === 'ready' && (state.list.items.length ? <nav aria-label="Workspace selection"><ul className="workspace-list">
        {state.list.items.map(workspace => <li key={workspace.id}>
          <button type="button" className="workspace-choice" aria-current={!state.creation.view && selected === workspace.id ? 'page' : undefined} onClick={() => void store.select(workspace.id)}>
            <span className="workspace-name">{workspace.name}</span>
            <span className="workspace-meta">{workspace.kind === 'personal' ? 'Personal' : 'Business'} <span aria-hidden="true">·</span> <span className="role-name">{workspace.role}</span></span>
          </button>
        </li>)}
      </ul></nav> : <p className="sidebar-empty">No workspaces yet. Create a business workspace to get started.</p>)}
      <p className="sidebar-help">Your role and access are managed by each workspace.</p>
    </aside>
  )
}
