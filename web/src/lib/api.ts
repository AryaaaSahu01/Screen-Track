export type User = { id: string; email: string; display_name: string; elevated: boolean }
export type Role = 'owner' | 'coordinator' | 'reviewer' | 'member'
export type Workspace = {
  id: string; kind: 'personal' | 'business'; name: string; time_zone: string
  owner_id: string; created_at: string; role: Role
}
export type WorkspacePage = { items: Workspace[]; next_cursor?: string }
export type AuthOptions = {email_signup_enabled:boolean;google_signup_enabled:boolean}
export type CreateWorkspaceInput = { request_id: string; name: string; time_zone: string }
export type ErrorKind = 'invalid' | 'unauthenticated' | 'denied' | 'not_found' | 'conflict' | 'rate_limited' | 'service' | 'network' | 'invalid_response'

export class ApiError extends Error {
  readonly status: number
  readonly kind: ErrorKind
  readonly code: string
  readonly requestId: string | null
  readonly retryAt: number | null

  constructor(kind: ErrorKind, message: string, options: { status?: number; code?: string; requestId?: string | null; retryAt?: number | null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
    this.status = options.status ?? 0
    this.code = options.code ?? kind
    this.requestId = options.requestId ?? null
    this.retryAt = options.retryAt ?? null
  }
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid response shape')
  return value as Record<string, unknown>
}
const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Invalid text field')
  return value
}
export const isUUID = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) &&
  value !== '00000000-0000-0000-0000-000000000000'
const uuid = (value: unknown): string => {
  if (!isUUID(value)) throw new Error('Invalid identifier')
  return value
}
function userResponse(value: unknown): User {
  const row = object(value)
  if (typeof row.elevated !== 'boolean') throw new Error('Invalid session')
  return { id: uuid(row.id), email: text(row.email), display_name: text(row.display_name), elevated: row.elevated }
}
export function workspaceResponse(value: unknown): Workspace {
  const row = object(value)
  if (row.kind !== 'personal' && row.kind !== 'business') throw new Error('Invalid workspace kind')
  if (!['owner', 'coordinator', 'reviewer', 'member'].includes(text(row.role))) throw new Error('Invalid role')
  if (!Number.isFinite(Date.parse(text(row.created_at)))) throw new Error('Invalid timestamp')
  return { id: uuid(row.id), kind: row.kind, name: text(row.name), time_zone: text(row.time_zone),
    owner_id: uuid(row.owner_id), created_at: text(row.created_at), role: row.role as Role }
}

function retryTime(raw: string | null, now: number): number | null {
  if (!raw) return null
  const target = /^\d+$/.test(raw.trim()) ? now + Number(raw.trim()) * 1000 : Date.parse(raw)
  return Number.isFinite(target) ? Math.max(now, target) : null
}
const cancelled = () => new DOMException('Request cancelled', 'AbortError')
export const isCancelled = (error: unknown) => error instanceof Error && error.name === 'AbortError'
export function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('network', 'Track My Screen could not be reached. Try again.')
}

type Fetcher = (path: string, options: RequestInit) => Promise<Response>
export function createApi(fetcher: Fetcher = (path, options) => globalThis.fetch(path, options), options: { now?: () => number; timeoutMs?: number } = {}) {
  const now = options.now ?? Date.now
  async function perform<T>(path: string, method: string, signal: AbortSignal | undefined, decode: ((value: unknown) => T) | null, body?: unknown): Promise<T> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    let timedOut = false
    if (signal?.aborted) throw cancelled()
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, options.timeoutMs ?? 10_000)
    try {
      const response = await fetcher(path, { method, signal: controller.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: body ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}) })
      if (signal?.aborted) throw cancelled()
      if (timedOut) throw new ApiError('network', 'Track My Screen took too long to respond. Try again.', { code: 'timeout' })
      if (!decode && response.status === 204) return undefined as T
      let payload: unknown
      if (response.headers.get('Content-Type')?.includes('application/json')) {
        try { payload = JSON.parse(await response.text()) } catch (error) {
          if (isCancelled(error) || signal?.aborted) throw cancelled()
        }
      }
      if (signal?.aborted) throw cancelled()
      if (timedOut) throw new ApiError('network', 'Track My Screen took too long to respond. Try again.', { code: 'timeout' })
      if (!response.ok) {
        const details = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
        const status = response.status
        const kind: ErrorKind = status === 401 ? 'unauthenticated' : status === 403 ? 'denied' : status === 404 ? 'not_found'
          : status === 409 ? 'conflict' : status === 429 ? 'rate_limited' : status >= 500 ? 'service' : 'invalid'
        const messages: Record<ErrorKind, string> = {
          unauthenticated: 'Your session has expired. Sign in to continue.', denied: 'Your permissions do not allow this action.',
          not_found: 'This workspace is no longer available.', conflict: 'This request conflicts with an existing resource.',
          rate_limited: 'Too many requests. Please wait before trying again.', service: 'Screen-Track is temporarily unavailable. Try again.',
          invalid: 'Check your input and try again.', network: 'Track My Screen could not be reached. Try again.', invalid_response: 'Track My Screen returned an unexpected response. Try again.',
        }
        const message = status < 500 && typeof details.message === 'string' && details.message.length <= 500 ? details.message : messages[kind]
        const code = typeof details.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(details.code) ? details.code : kind
        const requestId = typeof details.request_id === 'string' && /^[\w-]{1,96}$/.test(details.request_id) ? details.request_id : null
        throw new ApiError(kind, message, { status, code, requestId, retryAt: retryTime(response.headers.get('Retry-After'), now()) })
      }
      if (!decode) throw new ApiError('invalid_response', 'Track My Screen returned an unexpected response. Try again.', { status: response.status })
      try { return decode(payload) } catch {
        throw new ApiError('invalid_response', 'Track My Screen returned an unexpected response. Try again.', { status: response.status })
      }
    } catch (error) {
      if (signal?.aborted) throw cancelled()
      if (timedOut) throw new ApiError('network', 'Track My Screen took too long to respond. Try again.', { code: 'timeout' })
      if (error instanceof ApiError) throw error
      throw new ApiError('network', 'Track My Screen could not be reached. Try again.')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
  const validId = (id: string) => { if (!isUUID(id)) throw new ApiError('invalid', 'The workspace identifier is invalid.') }
  return {
    read: <T>(path:string, decode:(value:unknown)=>T, signal?:AbortSignal) => { if(!new RegExp('^/api/v1/[a-zA-Z0-9_/?=&%-]+$').test(path))throw new ApiError('invalid','Invalid API path.');return perform(path,'GET',signal,decode) },
    head: (path:string, signal?:AbortSignal) => { if(!new RegExp('^/api/v1/[a-zA-Z0-9_/?=&%-]+$').test(path))throw new ApiError('invalid','Invalid API path.');return perform(path,'HEAD',signal,()=>path) },
    mutate: <T>(path:string, method:'POST'|'PUT'|'DELETE', body:unknown, decode:((value:unknown)=>T)|null, signal?:AbortSignal) => {if(!new RegExp('^/api/v1/[a-zA-Z0-9_/-]+$').test(path))throw new ApiError('invalid','Invalid API path.');return perform<T>(path,method,signal,decode,body)},
    authOptions: (signal?: AbortSignal): Promise<AuthOptions> => perform('/api/v1/auth/options','GET',signal,value=>{
      const row=object(value)
      if(typeof row.email_signup_enabled!=='boolean'||typeof row.google_signup_enabled!=='boolean')throw Error('Invalid auth options')
      return {email_signup_enabled:row.email_signup_enabled,google_signup_enabled:row.google_signup_enabled}
    }),
    register: (signal?: AbortSignal) => perform('/api/v1/auth/register','POST',signal,value=>{
      const authorization_url=text(object(value).authorization_url)
      const url=new URL(authorization_url)
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Invalid provider URL')
      return {authorization_url}
    },{}),
    google: (signal?: AbortSignal) => perform('/api/v1/auth/google','POST',signal,value=>{
      const authorization_url=text(object(value).authorization_url)
      const url=new URL(authorization_url)
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Invalid provider URL')
      return {authorization_url}
    },{}),
    me: (signal?: AbortSignal) => perform('/api/v1/me', 'GET', signal, userResponse),
    logout: (signal?: AbortSignal) => perform<void>('/api/v1/auth/logout', 'POST', signal, null),
    stepUp: (signal?: AbortSignal) => perform('/api/v1/auth/step-up', 'POST', signal, value => {
      const authorization_url = text(object(value).authorization_url)
      const url = new URL(authorization_url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid provider URL')
      return { authorization_url }
    }),
    workspaces: async (cursor?: string, signal?: AbortSignal): Promise<WorkspacePage> => {
      if (cursor) validId(cursor)
      return perform(`/api/v1/workspaces?limit=30${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', signal, value => {
        const page = object(value)
        if (!Array.isArray(page.items)) throw new Error('Invalid workspace list')
        return { items: page.items.map(workspaceResponse), ...(page.next_cursor ? { next_cursor: uuid(page.next_cursor) } : {}) }
      })
    },
    workspace: async (id: string, signal?: AbortSignal) => { validId(id); return perform(`/api/v1/workspaces/${encodeURIComponent(id)}`, 'GET', signal, workspaceResponse) },
    createWorkspace: async (input: CreateWorkspaceInput, signal?: AbortSignal) => { validId(input.request_id); return perform('/api/v1/workspaces', 'POST', signal, workspaceResponse, input) },
  }
}
export type ScreenTrackApi = ReturnType<typeof createApi>
