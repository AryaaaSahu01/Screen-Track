import { ApiError, asApiError, isUUID } from '../../lib/api.ts'
import type { CreateWorkspaceInput, ScreenTrackApi, Workspace } from '../../lib/api.ts'
import { readStored, removeStored, writeStored } from '../../lib/storage.ts'
import type { StorageLike } from '../../lib/storage.ts'

export const selectionKey = (account: string) => `screen-track.workspace:${account}`
export const draftKey = (account: string) => `screen-track.creation:${account}`
export type FieldErrors = { name?: string; time_zone?: string }
export function validateWorkspace(name: string, zone: string): FieldErrors {
  const errors: FieldErrors = {}
  const cleanName = name.trim()
  if (!cleanName || Array.from(cleanName).length > 120 || /\p{Cc}/u.test(cleanName)) errors.name = 'Enter 1–120 characters without control characters.'
  const cleanZone = zone.trim()
  try {
    if (!cleanZone || cleanZone.length > 100 || (cleanZone !== 'UTC' && !cleanZone.includes('/')) || cleanZone.startsWith('/') || cleanZone.includes('..')) throw new Error()
    new Intl.DateTimeFormat('en', { timeZone: cleanZone }).format()
  } catch { errors.time_zone = 'Use UTC or a valid IANA time zone, such as Asia/Kolkata.' }
  return errors
}
type Selection =
  | { status: 'none' }
  | { status: 'loading'; id: string; focus: boolean }
  | { status: 'ready'; workspace: Workspace; focus: boolean }
  | { status: 'error'; id: string; error: ApiError; focus: boolean }
export type CreationState = {
  view: boolean; name: string; time_zone: string; status: 'idle' | 'pending' | 'error' | 'success'
  error: ApiError | null; fields: FieldErrors; resumed: boolean
}
export type WorkspaceState = {
  accountId: string | null
  list: { status: 'idle' | 'loading' | 'ready' | 'error'; items: Workspace[]; error: ApiError | null }
  selection: Selection
  creation: CreationState
  notice: string | null
}
type Intent = CreateWorkspaceInput & { accountId: string; createdAt: number }
type Options = {
  storage?: StorageLike; drafts?: StorageLike; now?: () => number; newRequestId?: () => string
  defaultTimeZone?: string; onExpired?: () => void
}

export class WorkspaceStore {
  private state: WorkspaceState
  private api: Pick<ScreenTrackApi, 'workspaces' | 'workspace' | 'createWorkspace'>
  private options: Options
  private zone: string
  private listeners = new Set<() => void>()
  private scope = 0
  private listVersion = 0
  private detailVersion = 0
  private createVersion = 0
  private listRequest: AbortController | null = null
  private detailRequest: AbortController | null = null
  private createRequest: AbortController | null = null
  private lastAccountId: string | null = null
  private intent: Intent | null = null
  private heldDraft: { accountId: string; creation: CreationState; intent: Intent | null } | null = null

  constructor(api: Pick<ScreenTrackApi, 'workspaces' | 'workspace' | 'createWorkspace'>, options: Options = {}) {
    this.api = api
    this.options = options
    this.zone = options.defaultTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
    this.state = this.empty()
  }
  private blankCreation(): CreationState { return { view: false, name: '', time_zone: this.zone, status: 'idle', error: null, fields: {}, resumed: false } }
  private empty(): WorkspaceState { return { accountId: null, list: { status: 'idle', items: [], error: null }, selection: { status: 'none' }, creation: this.blankCreation(), notice: null } }
  private now() { return (this.options.now ?? Date.now)() }
  getSnapshot = (): WorkspaceState => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish(state: WorkspaceState) { this.state = state; this.listeners.forEach(listener => listener()) }
  private cancel() {
    ++this.scope; ++this.listVersion; ++this.detailVersion; ++this.createVersion
    this.listRequest?.abort(); this.detailRequest?.abort(); this.createRequest?.abort()
  }
  clearAccountStorage(account: string | null): void {
    if (!account) return
    removeStored(this.options.storage, selectionKey(account))
    removeStored(this.options.drafts, draftKey(account))
    if (this.intent?.accountId === account) this.intent = null
    if (this.heldDraft?.accountId === account) this.heldDraft = null
    if (this.lastAccountId === account) this.lastAccountId = null
  }
  private expired() {
    this.clearAccountStorage(this.state.accountId)
    void this.setAccount(null)
    this.options.onExpired?.()
  }

  async setAccount(accountId: string | null): Promise<void> {
    if (accountId === this.state.accountId) return
    if (!accountId && this.state.accountId === this.lastAccountId && this.state.accountId && this.state.creation.view) {
      const creation = this.state.creation.status === 'pending'
        ? { ...this.state.creation, status: 'error' as const, error: new ApiError('network', 'Creation was not confirmed. Retry the same request safely.') }
        : this.state.creation
      this.heldDraft = { accountId: this.state.accountId, creation, intent: this.intent }
    }
    this.cancel()
    if (accountId && this.lastAccountId && accountId !== this.lastAccountId) this.clearAccountStorage(this.lastAccountId)
    this.intent = null
    let creation = this.blankCreation()
    let notice: string | null = null
    if (accountId) {
      this.lastAccountId = accountId
      if (this.heldDraft?.accountId === accountId) {
        creation = this.heldDraft.creation
        this.intent = this.heldDraft.intent
      }
      this.heldDraft = null
      const raw = readStored(this.options.drafts, draftKey(accountId))
      if (raw) {
        try {
          const saved = JSON.parse(raw) as Partial<Intent>
          if (saved.accountId !== accountId || !isUUID(saved.request_id) || typeof saved.name !== 'string' || typeof saved.time_zone !== 'string' ||
            typeof saved.createdAt !== 'number' || !Number.isFinite(saved.createdAt) || this.now() - saved.createdAt < 0 || this.now() - saved.createdAt > 15 * 60_000 ||
            Object.keys(validateWorkspace(saved.name, saved.time_zone)).length) throw new Error()
          this.intent = saved as Intent
          creation = { ...creation, view: true, name: saved.name, time_zone: saved.time_zone, resumed: true }
        } catch {
          removeStored(this.options.drafts, draftKey(accountId))
          notice = 'A previous creation draft expired or was unavailable. Check your workspaces before starting another.'
        }
      }
    }
    this.publish({ ...this.empty(), accountId, creation, notice })
    if (accountId) await this.loadAll()
  }

  async reload(): Promise<void> {
    if (this.state.creation.status === 'pending') return
    const selected = this.state.selection
    const preferred = selected.status === 'ready' ? selected.workspace.id : selected.status === 'none' ? undefined : selected.id
    await this.loadAll(preferred)
  }
  private async loadAll(preferred?: string): Promise<void> {
    const account = this.state.accountId
    if (!account) return
    const scope = this.scope
    const version = ++this.listVersion
    this.listRequest?.abort(); this.detailRequest?.abort(); ++this.detailVersion
    const request = this.listRequest = new AbortController()
    this.publish({ ...this.state, list: { status: 'loading', items: [], error: null }, selection: { status: 'none' } })
    try {
      const items = new Map<string, Workspace>()
      const cursors = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await this.api.workspaces(cursor, request.signal)
        if (scope !== this.scope || version !== this.listVersion) return
        page.items.forEach(item => items.set(item.id, item))
        cursor = page.next_cursor
        if (cursor && cursors.has(cursor)) throw new ApiError('invalid_response', 'The workspace list could not be completed. Refresh to try again.')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      const rows = [...items.values()]
      this.publish({ ...this.state, list: { status: 'ready', items: rows, error: null } })
      const saved = preferred ?? readStored(this.options.storage, selectionKey(account))
      if (saved && (!isUUID(saved) || !items.has(saved))) {
        removeStored(this.options.storage, selectionKey(account))
        this.publish({ ...this.state, notice: 'Your saved workspace is no longer available. Choose a workspace.' })
      } else if (rows.length) {
        await this.select(saved ?? rows.find(item => item.kind === 'personal')?.id ?? rows[0].id, false)
      }
    } catch (cause) {
      if (scope !== this.scope || version !== this.listVersion) return
      const error = asApiError(cause)
      if (error.status === 401) { this.expired(); return }
      this.publish({ ...this.state, list: { status: 'error', items: [], error }, selection: { status: 'none' } })
    }
  }

  async select(id: string, focus = true): Promise<void> {
    const account = this.state.accountId
    if (!account) return
    if (focus && this.state.creation.status === 'pending') {
      ++this.createVersion; this.createRequest?.abort()
      this.publish({ ...this.state, creation: { ...this.state.creation, view: false, status: 'error', error: new ApiError('network', 'Creation was not confirmed. Open New workspace to retry the same request safely.') } })
    }
    const scope = this.scope
    const version = ++this.detailVersion
    this.detailRequest?.abort()
    const request = this.detailRequest = new AbortController()
    this.publish({ ...this.state, selection: { status: 'loading', id, focus }, creation: { ...this.state.creation, view: focus ? false : this.state.creation.view } })
    try {
      if (!this.state.list.items.some(row => row.id === id)) throw new ApiError('not_found', 'Choose a workspace from your current list.', { status: 404 })
      const workspace = await this.api.workspace(id, request.signal)
      if (scope !== this.scope || version !== this.detailVersion) return
      if (workspace.id !== id) throw new ApiError('invalid_response', 'Track My Screen returned an unexpected workspace. Refresh to try again.')
      this.publish({ ...this.state, list: { ...this.state.list, items: this.state.list.items.map(row => row.id === id ? workspace : row) }, selection: { status: 'ready', workspace, focus } })
      writeStored(this.options.storage, selectionKey(account), id)
    } catch (cause) {
      if (scope !== this.scope || version !== this.detailVersion) return
      const error = asApiError(cause)
      if (error.status === 401) { this.expired(); return }
      removeStored(this.options.storage, selectionKey(account))
      this.publish({ ...this.state, selection: { status: 'error', id, error, focus } })
    }
  }

  beginCreate(): void {
    if (!this.state.accountId || this.state.creation.status === 'pending') return
    const creation = this.state.creation.status === 'success' ? this.blankCreation() : this.state.creation
    this.publish({ ...this.state, creation: { ...creation, view: true }, notice: null })
  }
  closeCreate(): void {
    if (this.state.creation.status === 'pending') return
    this.publish({ ...this.state, creation: { ...this.state.creation, view: false } })
  }
  setDraft(name: string, zone: string): void {
    if (this.state.creation.status === 'pending') return
    if (this.intent && (this.intent.name !== name.trim() || this.intent.time_zone !== zone.trim())) {
      removeStored(this.options.drafts, draftKey(this.intent.accountId))
      this.intent = null
    }
    this.publish({ ...this.state, creation: { ...this.state.creation, name, time_zone: zone, status: 'idle', error: null, fields: {}, resumed: false } })
  }
  private saveIntent(): boolean { return !!this.intent && writeStored(this.options.drafts, draftKey(this.intent.accountId), JSON.stringify(this.intent)) }
  prepareStepUp(): void {
    if (this.intent && !this.saveIntent()) throw new ApiError('invalid', 'This browser could not preserve your pending request. Retry here before leaving this page.')
  }

  async submit(): Promise<void> {
    const account = this.state.accountId
    const creation = this.state.creation
    if (!account || creation.status === 'pending' || (creation.error?.retryAt ?? 0) > this.now()) return
    const fields = validateWorkspace(creation.name, creation.time_zone)
    if (Object.keys(fields).length) { this.publish({ ...this.state, creation: { ...creation, status: 'error', fields, error: null } }); return }
    const scope = this.scope
    const version = ++this.createVersion
    const request = this.createRequest = new AbortController()
    try {
      if (!this.intent) this.intent = { accountId: account, createdAt: this.now(), request_id: (this.options.newRequestId ?? (() => crypto.randomUUID()))(), name: creation.name.trim(), time_zone: creation.time_zone.trim() }
      this.saveIntent()
      const { request_id, name, time_zone } = this.intent
      this.publish({ ...this.state, creation: { ...creation, status: 'pending', fields: {}, error: null } })
      const workspace = await this.api.createWorkspace({ request_id, name, time_zone }, request.signal)
      if (scope !== this.scope || version !== this.createVersion) return
      removeStored(this.options.drafts, draftKey(account)); this.intent = null
      const items = this.state.list.items.filter(row => row.id !== workspace.id).concat(workspace)
      this.publish({ ...this.state, list: { status: 'ready', items, error: null }, selection: { status: 'loading', id: workspace.id, focus: true },
        creation: { ...this.blankCreation(), status: 'success' }, notice: 'Workspace created.' })
      await this.select(workspace.id)
    } catch (cause) {
      if (scope !== this.scope || version !== this.createVersion) return
      const error = asApiError(cause)
      if (error.status === 401) { this.expired(); return }
      this.publish({ ...this.state, creation: { ...this.state.creation, status: 'error', error } })
    }
  }
  stop(): void { this.cancel() }
}
