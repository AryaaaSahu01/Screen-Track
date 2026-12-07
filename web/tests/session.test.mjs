import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError } from '../src/lib/api.ts'

const user = { id: '11111111-1111-4111-8111-111111111111', email: 'fixture@example.test', display_name: 'Fixture Alex', elevated: false }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const load = () => import('../src/features/session/session.ts')
const api = (overrides = {}) => ({ me: async () => user, logout: async () => undefined, stepUp: async () => ({ authorization_url: 'https://provider.example.test/authorize' }), ...overrides })

test('session bootstrap distinguishes signed-out from recoverable service failure', async () => {
  const { SessionStore } = await load()
  const signedOut = new SessionStore(api({ me: async () => { throw new ApiError('unauthenticated', 'Sign in', { status: 401 }) } }))
  assert.equal(signedOut.getSnapshot().status, 'checking')
  await signedOut.restore()
  assert.deepEqual(signedOut.getSnapshot(), { status: 'signed_out', reason: 'initial' })
  const failed = new SessionStore(api({ me: async () => { throw new ApiError('service', 'Unavailable', { status: 503 }) } }))
  await failed.restore()
  assert.equal(failed.getSnapshot().status, 'failure')
  assert.equal(failed.getSnapshot().operation, 'session')
})

test('session restoration and revalidation invalidate old scoped content before requests complete', async () => {
  const { SessionStore } = await load()
  const invalidations = []
  let fail = false
  const store = new SessionStore(api({ me: async () => { if (fail) throw new ApiError('network', 'Offline'); return user } }), { onContextChange: (...args) => invalidations.push(args) })
  await store.restore()
  assert.equal(store.getSnapshot().user.id, user.id)
  fail = true
  const check = store.restore()
  assert.equal(store.getSnapshot().status, 'checking')
  assert.deepEqual(invalidations.at(-1), ['checking', user.id])
  await check
  assert.equal(store.getSnapshot().status, 'failure')
})

test('logout clears scoped content immediately but requires success or expiry before signed-out state', async () => {
  const { SessionStore } = await load()
  for (const status of [204, 401, 503]) {
    const logout = deferred()
    const events = []
    const store = new SessionStore(api({ logout: () => logout.promise }), { onContextChange: (...args) => events.push(args) })
    await store.restore()
    const pending = store.logout()
    assert.deepEqual(events.at(-1), ['logout', user.id])
    assert.equal(store.getSnapshot().status, 'checking')
    logout.resolve(status === 204 ? undefined : Promise.reject(new ApiError(status === 401 ? 'unauthenticated' : 'service', 'Fixture failure', { status })))
    await pending
    assert.equal(store.getSnapshot().status, status === 503 ? 'failure' : 'signed_out')
    if (status === 503) assert.equal(store.getSnapshot().operation, 'logout')
  }
})

test('login and step-up use document navigation and preserve pending intent before leaving', async () => {
  const { SessionStore } = await load()
  const visited = []
  const order = []
  const store = new SessionStore(api(), { navigate: url => { order.push('navigate'); visited.push(url) }, beforeStepUp: () => { order.push('persist') } })
  store.login()
  assert.equal(visited[0], '/api/v1/auth/login')
  await store.restore()
  await store.stepUp()
  assert.deepEqual(order.slice(-2), ['persist', 'navigate'])
  assert.equal(visited[1], 'https://provider.example.test/authorize')
})

test('rehydration broadcasts identity changes without storing lifecycle markers or looping on rechecks', async () => {
  const { SessionStore } = await load()
  let current = user
  let events = 0
  const store = new SessionStore(api({ me: async () => current }), { broadcast: () => events++ })
  await store.restore()
  assert.equal(events, 1)
  await store.restore()
  assert.equal(events, 1)
  current = { ...user, id: '44444444-4444-4444-8444-444444444444' }
  await store.restore()
  assert.equal(events, 2)
  await store.logout()
  assert.equal(events, 3)
})

test('step-up denial keeps the session; step-up expiry clears it', async () => {
  const { SessionStore } = await load()
  for (const status of [403, 401]) {
    const store = new SessionStore(api({ stepUp: async () => { throw new ApiError(status === 401 ? 'unauthenticated' : 'denied', 'Denied', { status }) } }))
    await store.restore()
    await store.stepUp()
    assert.equal(store.getSnapshot().status, status === 401 ? 'signed_out' : 'signed_in')
    if (status === 403) assert.equal(store.getSnapshot().actionError.status, 403)
  }
})

test('step-up respects Retry-After even when invoked through another control', async () => {
  const { SessionStore } = await load()
  let now = 1000
  let calls = 0
  const store = new SessionStore(api({ stepUp: async () => { calls++; throw new ApiError('rate_limited', 'Wait', { status: 429, retryAt: 3000 }) } }), { now: () => now })
  await store.restore()
  await store.stepUp()
  await store.stepUp()
  assert.equal(calls, 1)
  now = 3000
  await store.stepUp()
  assert.equal(calls, 2)
})

test('late previous-account session responses cannot overwrite the current identity', async () => {
  const { SessionStore } = await load()
  const first = deferred()
  const second = deferred()
  const signals = []
  const store = new SessionStore(api({ me: signal => { signals.push(signal); return signals.length === 1 ? first.promise : second.promise } }))
  const old = store.restore()
  const current = store.restore()
  const next = { ...user, id: '44444444-4444-4444-8444-444444444444', display_name: 'Fixture Sam' }
  second.resolve(next)
  await current
  first.resolve(user)
  await old
  assert.equal(signals[0].aborted, true)
  assert.equal(store.getSnapshot().user.id, next.id)
})

test('logout and lifecycle cleanup fence late restores and allow a clean remount', async () => {
  const { SessionStore } = await load()
  const late = deferred()
  let calls = 0
  const store = new SessionStore(api({ me: () => ++calls === 1 ? late.promise : Promise.resolve(user) }))
  const pending = store.restore()
  await store.logout()
  late.resolve(user)
  await pending
  assert.equal(store.getSnapshot().status, 'signed_out')
  store.stop()
  await store.restore()
  assert.equal(store.getSnapshot().status, 'signed_in')
})

test('late step-up completion cannot redirect after logout', async () => {
  const { SessionStore } = await load()
  const step = deferred()
  const visited = []
  const store = new SessionStore(api({ stepUp: () => step.promise }), { navigate: url => visited.push(url) })
  await store.restore()
  const pending = store.stepUp()
  await store.logout()
  step.resolve({ authorization_url: 'https://provider.example.test/authorize' })
  await pending
  assert.deepEqual(visited, [])
  assert.equal(store.getSnapshot().status, 'signed_out')
})

test('app composition clears workspace/create state before logout and fences another account from late creation', async () => {
  const { ShellController } = await import('../src/app/controller.ts')
  const oldCreate = deferred()
  const other = { ...user, id: '44444444-4444-4444-8444-444444444444' }
  let identity = user
  const workspace = () => ({ id: identity === user ? '22222222-2222-4222-8222-222222222222' : '33333333-3333-4333-8333-333333333333', kind: 'personal', name: identity.display_name, time_zone: 'UTC', owner_id: identity.id, created_at: '2026-12-07T00:00:00Z', role: 'owner' })
  const shell = new ShellController({ api: { ...api({ me: async () => identity }), workspaces: async () => ({ items: [workspace()] }), workspace: async () => workspace(), createWorkspace: () => oldCreate.promise } })
  await shell.session.restore(); await new Promise(resolve => setImmediate(resolve))
  shell.workspaces.beginCreate(); shell.workspaces.setDraft('Old account creation', 'UTC')
  const pending = shell.workspaces.submit()
  const logout = shell.session.logout()
  assert.equal(shell.workspaces.getSnapshot().accountId, null)
  assert.deepEqual(shell.workspaces.getSnapshot().list.items, [])
  await logout
  identity = other
  await shell.session.restore(); await new Promise(resolve => setImmediate(resolve))
  oldCreate.resolve({ ...workspace(), name: 'Old account creation' }); await pending
  assert.equal(shell.workspaces.getSnapshot().accountId, other.id)
  assert.equal(shell.workspaces.getSnapshot().list.items.some(row => row.name === 'Old account creation'), false)
})
