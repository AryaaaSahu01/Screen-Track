import { createApi } from '../lib/api.ts'
import type { ScreenTrackApi } from '../lib/api.ts'
import { availableStorage } from '../lib/storage.ts'
import type { StorageLike } from '../lib/storage.ts'
import { SessionStore } from '../features/session/session.ts'
import { WorkspaceStore } from '../features/workspaces/workspaces.ts'

export const sessionEventChannel = 'screen-track.session'
export class ShellController {
  readonly session: SessionStore
  readonly workspaces: WorkspaceStore
  private events: BroadcastChannel | null = null
  constructor(options: { api?: ScreenTrackApi; storage?: StorageLike; drafts?: StorageLike; navigate?: (url: string) => void } = {}) {
    const api = options.api ?? createApi()
    const storage = options.storage ?? availableStorage('localStorage')
    const drafts = options.drafts ?? availableStorage('sessionStorage')
    this.workspaces = new WorkspaceStore(api, { storage, drafts, onExpired: () => this.session.expire() })
    this.session = new SessionStore(api, {
      navigate: options.navigate,
      beforeStepUp: () => this.workspaces.prepareStepUp(),
      broadcast: () => this.events?.postMessage('session-changed'),
      onContextChange: (reason, account) => {
        if (reason !== 'checking') this.workspaces.clearAccountStorage(account)
        void this.workspaces.setAccount(null)
      },
    })
    this.session.subscribe(() => {
      const state = this.session.getSnapshot()
      if (state.status === 'signed_in') void this.workspaces.setAccount(state.user.id)
    })
  }
  listenForSessionChanges(onChange: () => void): () => void {
    if (typeof BroadcastChannel !== 'function') return () => {}
    try {
      const events = new BroadcastChannel(sessionEventChannel)
      this.events = events
      events.onmessage = event => { if (event.data === 'session-changed') onChange() }
      return () => { events.close(); if (this.events === events) this.events = null }
    } catch { return () => {} }
  }
  stop(): void { this.session.stop(); this.workspaces.stop() }
}
