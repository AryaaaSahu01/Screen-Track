import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError } from '../src/lib/api.ts'

const account = '11111111-1111-4111-8111-111111111111'
const otherAccount = '44444444-4444-4444-8444-444444444444'
const first = { id: '22222222-2222-4222-8222-222222222222', kind: 'personal', name: 'Fixture personal', time_zone: 'UTC', owner_id: account, created_at: '2026-12-07T00:00:00Z', role: 'owner' }
const second = { ...first, id: '33333333-3333-4333-8333-333333333333', kind: 'business', name: 'Fixture studio' }
const requestId = '55555555-5555-4555-8555-555555555555'
const nextRequestId = '66666666-6666-4666-8666-666666666666'
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const memory = () => { const map = new Map(); return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) } }
const load = () => import('../src/features/workspaces/workspaces.ts')
const api = (overrides = {}) => ({ workspaces: async () => ({ items: [first, second] }), workspace: async id => id === first.id ? first : second, createWorkspace: async () => second, ...overrides })
const options = (overrides = {}) => ({ storage: memory(), drafts: memory(), newRequestId: () => requestId, defaultTimeZone: 'UTC', ...overrides })

test('session revalidation preserves an unsent draft only for the same account, while logout clears it', async () => {
  const { WorkspaceStore } = await load()
  const store = new WorkspaceStore(api(), options())
  await store.setAccount(account)
  store.beginCreate()
  store.setDraft('Unsent team name', 'Asia/Kolkata')
  await store.setAccount(null)
  assert.equal(store.getSnapshot().creation.name, '')
  await store.setAccount(account)
  assert.equal(store.getSnapshot().creation.name, 'Unsent team name')
  assert.equal(store.getSnapshot().creation.view, true)
  await store.setAccount(null)
  await store.setAccount(otherAccount)
  assert.equal(store.getSnapshot().creation.name, '')
  store.beginCreate()
  store.setDraft('Another draft', 'UTC')
  store.clearAccountStorage(otherAccount)
  await store.setAccount(null)
  await store.setAccount(otherAccount)
  assert.equal(store.getSnapshot().creation.name, '')
})

test('revalidation during an unconfirmed creation keeps a retryable intent even when storage is blocked', async () => {
  const { WorkspaceStore } = await load()
  const blocked = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') } }
  const late = deferred()
  const requests = []
  const store = new WorkspaceStore(api({ createWorkspace: async input => { requests.push(input); return requests.length === 1 ? late.promise : second } }), options({ drafts: blocked }))
  await store.setAccount(account)
  store.beginCreate()
  store.setDraft('Pending team', 'UTC')
  const old = store.submit()
  await store.setAccount(null)
  await store.setAccount(account)
  assert.equal(store.getSnapshot().creation.status, 'error')
  await store.submit()
  assert.equal(requests.length, 2)
  assert.equal(requests[0].request_id, requests[1].request_id)
  late.resolve(second)
  await old
})

test('workspace loading honors every page and revalidates details instead of trusting list roles', async () => {
  const { WorkspaceStore } = await load()
  const cursors = []
  const store = new WorkspaceStore(api({ workspaces: async cursor => { cursors.push(cursor); return cursor ? { items: [second] } : { items: [first], next_cursor: first.id } }, workspace: async () => ({ ...first, role: 'reviewer' }) }), options())
  await store.setAccount(account)
  assert.deepEqual(cursors, [undefined, first.id])
  assert.equal(store.getSnapshot().list.items.length, 2)
  assert.equal(store.getSnapshot().selection.workspace.role, 'reviewer')
  assert.equal(store.getSnapshot().list.items[0].role, 'reviewer')
})

test('saved selection on a later page is authorized before being restored', async () => {
  const { WorkspaceStore, selectionKey } = await load()
  const config = options()
  config.storage.setItem(selectionKey(account), second.id)
  const details = []
  const store = new WorkspaceStore(api({ workspaces: async cursor => cursor ? { items: [second] } : { items: [first], next_cursor: first.id }, workspace: async id => { details.push(id); return second } }), config)
  await store.setAccount(account)
  assert.deepEqual(details, [second.id])
})

test('invalid or inaccessible saved selections show a choice and never expose cached data', async () => {
  const { WorkspaceStore, selectionKey } = await load()
  for (const saved of ['not-an-id', otherAccount]) {
    const config = options()
    config.storage.setItem(selectionKey(account), saved)
    let details = 0
    const store = new WorkspaceStore(api({ workspace: async () => { details++; return first } }), config)
    await store.setAccount(account)
    assert.equal(details, 0)
    assert.equal(store.getSnapshot().selection.status, 'none')
    assert.match(store.getSnapshot().notice, /saved workspace/i)
    assert.equal(config.storage.getItem(selectionKey(account)), null)
  }
})

test('rapid workspace switching clears old detail immediately and fences delayed responses', async () => {
  const { WorkspaceStore } = await load()
  const delays = new Map()
  const signals = []
  let delay = false
  const store = new WorkspaceStore(api({ workspace: (id, signal) => { if (!delay) return Promise.resolve(first); signals.push(signal); const d = deferred(); delays.set(id, d); return d.promise } }), options())
  await store.setAccount(account)
  delay = true
  const old = store.select(second.id)
  assert.equal(store.getSnapshot().selection.status, 'loading')
  assert.equal(store.getSnapshot().selection.workspace, undefined)
  const current = store.select(first.id)
  delays.get(first.id).resolve(first)
  await current
  delays.get(second.id).resolve(second)
  await old
  assert.equal(signals[0].aborted, true)
  assert.equal(store.getSnapshot().selection.workspace.id, first.id)
})

test('denied/not-found details show their own error without keeping the previous workspace', async () => {
  const { WorkspaceStore } = await load()
  for (const status of [403, 404]) {
    const store = new WorkspaceStore(api({ workspace: async id => { if (id === second.id) throw new ApiError(status === 403 ? 'denied' : 'not_found', 'Unavailable', { status }); return first } }), options())
    await store.setAccount(account)
    await store.select(second.id)
    assert.equal(store.getSnapshot().selection.status, 'error')
    assert.equal(store.getSnapshot().selection.error.status, status)
    assert.equal(store.getSnapshot().selection.workspace, undefined)
  }
})

test('account changes fence old list/detail results and never restore another account selection', async () => {
  const { WorkspaceStore } = await load()
  const oldList = deferred()
  let calls = 0
  const store = new WorkspaceStore(api({ workspaces: () => ++calls === 1 ? oldList.promise : Promise.resolve({ items: [{ ...second, owner_id: otherAccount }] }) }), options())
  const old = store.setAccount(account)
  await store.setAccount(otherAccount)
  oldList.resolve({ items: [first] })
  await old
  assert.equal(store.getSnapshot().accountId, otherAccount)
  assert.deepEqual(store.getSnapshot().list.items.map(row => row.id), [second.id])
})

test('empty lists and looping cursors produce complete empty/error states', async () => {
  const { WorkspaceStore } = await load()
  const empty = new WorkspaceStore(api({ workspaces: async () => ({ items: [] }) }), options())
  await empty.setAccount(account)
  assert.equal(empty.getSnapshot().list.status, 'ready')
  assert.equal(empty.getSnapshot().selection.status, 'none')
  let pages = 0
  const loop = new WorkspaceStore(api({ workspaces: async () => { pages++; return { items: [first], next_cursor: first.id } } }), options())
  await loop.setAccount(account)
  assert.equal(loop.getSnapshot().list.status, 'error')
  assert.equal(pages, 2)
})

test('workspace 401 triggers identity expiry and removes scoped display state', async () => {
  const { WorkspaceStore } = await load()
  let expired = false
  let store
  store = new WorkspaceStore(api({ workspaces: async () => { throw new ApiError('unauthenticated', 'Expired', { status: 401 }) } }), options({ onExpired: () => { expired = true; void store.setAccount(null) } }))
  await store.setAccount(account)
  assert.equal(expired, true)
  assert.equal(store.getSnapshot().accountId, null)
  assert.equal(store.getSnapshot().list.items.length, 0)
})

test('creation validation follows backend Unicode/control/time-zone rules without sending invalid input', async () => {
  const { WorkspaceStore, validateWorkspace } = await load()
  assert.deepEqual(validateWorkspace('😀'.repeat(120), 'Asia/Kolkata'), {})
  for (const name of ['', 'a'.repeat(121), 'bad\u0001name']) assert.ok(validateWorkspace(name, 'UTC').name)
  for (const zone of ['', 'Local', 'GMT', '/Europe/London', 'Etc/../UTC', 'Not/AZone']) assert.ok(validateWorkspace('Studio', zone).time_zone)
  let creates = 0
  const store = new WorkspaceStore(api({ createWorkspace: async () => { creates++; return second } }), options())
  await store.setAccount(account)
  store.beginCreate()
  store.setDraft('', 'UTC')
  await store.submit()
  assert.ok(store.getSnapshot().creation.fields.name)
  assert.equal(creates, 0)
})

test('duplicate submission produces one HTTP creation and selects the revalidated result', async () => {
  const { WorkspaceStore } = await load()
  const pending = deferred()
  const bodies = []
  const store = new WorkspaceStore(api({ createWorkspace: body => { bodies.push(body); return pending.promise } }), options())
  await store.setAccount(account)
  store.beginCreate()
  store.setDraft('  Fixture studio  ', 'UTC')
  const creating = store.submit()
  await store.submit()
  assert.equal(store.getSnapshot().creation.status, 'pending')
  assert.equal(bodies.length, 1)
  pending.resolve(second)
  await creating
  assert.deepEqual(bodies[0], { request_id: requestId, name: 'Fixture studio', time_zone: 'UTC' })
  assert.equal(store.getSnapshot().selection.workspace.id, second.id)
  assert.equal(store.getSnapshot().creation.view, false)
})

test('network retry reuses its request ID while changed input starts a distinct intent', async () => {
  const { WorkspaceStore } = await load()
  const bodies = []
  let ids = 0
  const store = new WorkspaceStore(api({ createWorkspace: async body => { bodies.push(body); throw new ApiError('network', 'Offline') } }), options({ newRequestId: () => ++ids === 1 ? requestId : nextRequestId }))
  await store.setAccount(account)
  store.beginCreate(); store.setDraft('Studio', 'UTC')
  await store.submit(); await store.submit()
  assert.equal(bodies[0].request_id, bodies[1].request_id)
  store.setDraft('New studio', 'UTC'); await store.submit()
  assert.equal(bodies[2].request_id, nextRequestId)
})

test('creation respects Retry-After and preserves the same intent after the wait', async () => {
  const { WorkspaceStore } = await load()
  let now = 0
  const bodies = []
  const store = new WorkspaceStore(api({ createWorkspace: async body => { bodies.push(body); if (bodies.length === 1) throw new ApiError('rate_limited', 'Wait', { status: 429, retryAt: 1000 }); return second } }), options({ now: () => now }))
  await store.setAccount(account)
  store.beginCreate(); store.setDraft('Studio', 'UTC')
  await store.submit(); await store.submit()
  assert.equal(bodies.length, 1)
  now = 1001; await store.submit()
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].request_id, bodies[1].request_id)
})

test('step-up round trip restores the same account-scoped creation intent without auto-submission', async () => {
  const { WorkspaceStore } = await load()
  const config = options()
  const bodies = []
  const store = new WorkspaceStore(api({ createWorkspace: async body => { bodies.push(body); throw new ApiError('denied', 'Confirm identity', { status: 403, code: 'step_up_required' }) } }), config)
  await store.setAccount(account)
  store.beginCreate(); store.setDraft('Studio', 'Asia/Kolkata'); await store.submit(); store.prepareStepUp()
  const resumed = new WorkspaceStore(api({ createWorkspace: async body => { bodies.push(body); return second } }), { ...config, newRequestId: () => nextRequestId })
  await resumed.setAccount(account)
  assert.equal(resumed.getSnapshot().creation.view, true)
  assert.equal(resumed.getSnapshot().creation.name, 'Studio')
  assert.equal(bodies.length, 1)
  await resumed.submit()
  assert.deepEqual(bodies[1], bodies[0])
})

test('logout clears saved selection/intent and late creation cannot enter the next account', async () => {
  const { WorkspaceStore, selectionKey, draftKey } = await load()
  const config = options()
  const pending = deferred()
  const store = new WorkspaceStore(api({ createWorkspace: () => pending.promise }), config)
  await store.setAccount(account)
  store.beginCreate(); store.setDraft('Old account request', 'UTC')
  const creating = store.submit()
  store.clearAccountStorage(account)
  await store.setAccount(otherAccount)
  pending.resolve({ ...second, name: 'Old account request' })
  await creating
  assert.equal(store.getSnapshot().accountId, otherAccount)
  assert.equal(store.getSnapshot().creation.name, '')
  assert.equal(store.getSnapshot().list.items.some(row => row.name === 'Old account request'), false)
  assert.equal(config.storage.getItem(selectionKey(account)), null)
  assert.equal(config.drafts.getItem(draftKey(account)), null)
})

test('workspace switch fences an in-flight creation and preserves its safe retry intent', async () => {
  const { WorkspaceStore } = await load()
  const pending = deferred()
  let calls = 0
  const store = new WorkspaceStore(api({ createWorkspace: () => ++calls === 1 ? pending.promise : Promise.resolve(second) }), options())
  await store.setAccount(account)
  store.beginCreate(); store.setDraft('Studio', 'UTC')
  const creating = store.submit()
  await store.select(first.id)
  pending.resolve(second); await creating
  assert.equal(store.getSnapshot().selection.workspace.id, first.id)
  assert.equal(store.getSnapshot().creation.view, false)
  store.beginCreate(); await store.submit()
  assert.equal(store.getSnapshot().selection.workspace.id, second.id)
})

test('blocked storage cannot crash the app or silently lose an intent during step-up', async () => {
  const { WorkspaceStore } = await load()
  const blocked = { getItem: () => { throw new Error('Blocked') }, setItem: () => { throw new Error('Blocked') }, removeItem: () => { throw new Error('Blocked') } }
  const store = new WorkspaceStore(api({ createWorkspace: async () => { throw new ApiError('denied', 'Confirm', { status: 403, code: 'step_up_required' }) } }), options({ storage: blocked, drafts: blocked }))
  await store.setAccount(account)
  store.beginCreate(); store.setDraft('Studio', 'UTC'); await store.submit()
  assert.throws(() => store.prepareStepUp(), error => error instanceof ApiError)
})
