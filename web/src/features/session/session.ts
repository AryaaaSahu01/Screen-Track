import {accountNavigationURL} from '../../lib/accountNavigation.ts'
import { asApiError } from '../../lib/api.ts'
import type { ApiError, ScreenTrackApi, User } from '../../lib/api.ts'

export type SessionState =
  | { status: 'checking'; operation: 'session' | 'logout' }
  | { status: 'signed_out'; reason: 'initial' | 'expired' | 'logout' }
  | { status: 'signed_in'; user: User; elevation: 'idle' | 'pending'; actionError: ApiError | null }
  | { status: 'failure'; operation: 'session' | 'logout'; error: ApiError }
type Options = {
  now?: () => number
  navigate?: (url: string) => void
  beforeStepUp?: () => void
  broadcast?: () => void
  onContextChange?: (reason: 'checking' | 'logout' | 'expired', accountId: string | null) => void
}

export class SessionStore {
  private state: SessionState = { status: 'checking', operation: 'session' }
  private listeners = new Set<() => void>()
  private api: Pick<ScreenTrackApi, 'me' | 'logout' | 'stepUp'>
  private options: Options
  private version = 0
  private request: AbortController | null = null
  private lastAccountId: string | null = null

  constructor(api: Pick<ScreenTrackApi, 'me' | 'logout' | 'stepUp'>, options: Options = {}) {
    this.api = api
    this.options = options
  }
  getSnapshot = (): SessionState => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish(state: SessionState) { this.state = state; this.listeners.forEach(listener => listener()) }
  private begin() {
    this.request?.abort()
    this.request = new AbortController()
    return { version: ++this.version, signal: this.request.signal }
  }
  private navigate(url: string) { (this.options.navigate ?? (target => window.location.assign(accountNavigationURL(target))))(url) }

  async restore(): Promise<void> {
    if (this.state.status === 'checking' && this.state.operation === 'logout') return
    const { version, signal } = this.begin()
    this.options.onContextChange?.('checking', this.lastAccountId)
    this.publish({ status: 'checking', operation: 'session' })
    try {
      const user = await this.api.me(signal)
      if (version !== this.version) return
      const changed = this.lastAccountId !== user.id
      this.lastAccountId = user.id
      this.publish({ status: 'signed_in', user, elevation: 'idle', actionError: null })
      if (changed) this.options.broadcast?.()
    } catch (cause) {
      if (version !== this.version) return
      const error = asApiError(cause)
      if (error.status === 401) this.expire()
      else this.publish({ status: 'failure', operation: 'session', error })
    }
  }

  login(): void {
    this.navigate('/api/v1/auth/login')
  }
  expire(): void {
    this.stop()
    this.options.onContextChange?.('expired', this.lastAccountId)
    const reason = this.lastAccountId ? 'expired' : 'initial'
    this.lastAccountId = null
    this.publish({ status: 'signed_out', reason })
  }

  async logout(): Promise<void> {
    if (this.state.status === 'checking' && this.state.operation === 'logout') return
    const { version, signal } = this.begin()
    this.options.onContextChange?.('logout', this.lastAccountId)
    this.publish({ status: 'checking', operation: 'logout' })
    try {
      await this.api.logout(signal)
      if (version !== this.version) return
    } catch (cause) {
      if (version !== this.version) return
      const error = asApiError(cause)
      if (error.status !== 401) { this.publish({ status: 'failure', operation: 'logout', error }); return }
    }
    this.lastAccountId = null
    this.publish({ status: 'signed_out', reason: 'logout' })
    this.options.broadcast?.()
  }

  async stepUp(): Promise<void> {
    const state = this.state
    if (state.status !== 'signed_in' || state.elevation === 'pending' || (state.actionError?.retryAt ?? 0) > (this.options.now ?? Date.now)()) return
    const { version, signal } = this.begin()
    this.publish({ ...state, elevation: 'pending', actionError: null })
    try {
      const { authorization_url } = await this.api.stepUp(signal)
      if (version !== this.version) return
      this.options.beforeStepUp?.()
      this.navigate(authorization_url)
    } catch (cause) {
      if (version !== this.version) return
      const error = asApiError(cause)
      if (error.status === 401) this.expire()
      else this.publish({ ...state, elevation: 'idle', actionError: error })
    }
  }
  stop(): void { ++this.version; this.request?.abort(); this.request = null }
}
