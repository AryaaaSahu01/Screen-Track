import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'

const user = { id: '11111111-1111-4111-8111-111111111111', email: 'fixture@example.test', display_name: 'Fixture Alex', elevated: false }
const workspace = { id: '22222222-2222-4222-8222-222222222222', kind: 'business', name: 'Fixture Studio', time_zone: 'UTC', owner_id: user.id, created_at: '2026-12-07T00:00:00Z', role: 'owner' }
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const load = () => import('../src/lib/api.ts')

test('API boundary reads real HTTP JSON and handles logout 204 without parsing a body', async (t) => {
  const { createApi } = await load()
  const server = createServer((request, response) => {
    if (request.url === '/api/v1/me') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(user))
    } else if (request.method === 'POST' && request.url === '/api/v1/auth/logout') {
      response.writeHead(204).end()
    } else response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const api = createApi((path, options) => fetch(new URL(path, base), options))
  assert.deepEqual(await api.me(), user)
  assert.equal(await api.logout(), undefined)
})

test('API requests keep cookies same-origin, avoid caches/redirects and serialize exact create contract', async () => {
  const { createApi } = await load()
  let sent
  const api = createApi(async (path, options) => { sent = { path, options }; return json(workspace, 201) })
  const input = { request_id: '33333333-3333-4333-8333-333333333333', name: workspace.name, time_zone: 'UTC' }
  assert.deepEqual(await api.createWorkspace(input), workspace)
  assert.equal(sent.path, '/api/v1/workspaces')
  assert.equal(sent.options.method, 'POST')
  assert.equal(sent.options.credentials, 'same-origin')
  assert.equal(sent.options.cache, 'no-store')
  assert.equal(sent.options.redirect, 'error')
  assert.equal(new Headers(sent.options.headers).get('Content-Type'), 'application/json')
  assert.deepEqual(JSON.parse(sent.options.body), input)
})

test('API distinguishes authorization, missing, conflict, throttling and service failures', async () => {
  const { createApi, ApiError } = await load()
  for (const [status, kind] of [[401, 'unauthenticated'], [403, 'denied'], [404, 'not_found'], [409, 'conflict'], [429, 'rate_limited'], [503, 'service']]) {
    const api = createApi(async () => json({ code: 'fixture_error', message: 'A public message', request_id: `req-${status}` }, status))
    await assert.rejects(api.me(), error => error instanceof ApiError && error.status === status && error.kind === kind && error.requestId === `req-${status}`)
  }
})

test('API honors Retry-After seconds and dates without displaying internal service details', async () => {
  const { createApi } = await load()
  const now = Date.parse('2026-12-07T00:00:00Z')
  for (const retry of ['7', 'Mon, 07 Dec 2026 00:00:07 GMT']) {
    const api = createApi(async () => json({ code: 'internal_error', message: 'secret-database-password' }, 503, { 'Retry-After': retry }), { now: () => now })
    await assert.rejects(api.me(), error => error.retryAt === now + 7000 && !error.message.includes('secret'))
  }
})

test('API rejects HTML, malformed JSON, wrong success shapes and unexpected empty session responses', async () => {
  const { createApi } = await load()
  for (const response of [new Response('<html>proxy details</html>', { status: 502 }), new Response('{', { headers: { 'Content-Type': 'application/json' } }), json({ ...user, elevated: 'yes' }), new Response(null, { status: 204 })]) {
    await assert.rejects(createApi(async () => response).me(), error => error.kind === 'service' || error.kind === 'invalid_response')
  }
})

test('API forwards cancellation and discards a successful response after caller cancellation', async () => {
  const { createApi } = await load()
  const controller = new AbortController()
  let release
  let transportSignal
  const api = createApi((_path, options) => { transportSignal = options.signal; return new Promise(resolve => { release = resolve }) })
  const request = api.me(controller.signal)
  controller.abort()
  release(json(user))
  await assert.rejects(request, error => error.name === 'AbortError')
  assert.equal(transportSignal.aborted, true)
})

test('API timeouts are recoverable failures rather than authentication loss', async () => {
  const { createApi } = await load()
  const api = createApi((_path, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))), { timeoutMs: 5 })
  await assert.rejects(api.me(), error => error.kind === 'network' && error.code === 'timeout')
})

test('API honors page cursors and rejects invalid workspace IDs before transport', async () => {
  const { createApi } = await load()
  const calls = []
  const api = createApi(async path => { calls.push(path); return json({ items: [workspace], next_cursor: workspace.id }) })
  assert.deepEqual(await api.workspaces(workspace.id), { items: [workspace], next_cursor: workspace.id })
  assert.equal(calls[0], `/api/v1/workspaces?limit=30&cursor=${workspace.id}`)
  await assert.rejects(api.workspace('https://untrusted.example.test'), error => error.kind === 'invalid')
  assert.equal(calls.length, 1)
})

test('step-up URL must be an absolute HTTP(S) provider destination, not executable input', async () => {
  const { createApi } = await load()
  const api = createApi(async () => json({ authorization_url: 'javascript:alert(1)' }))
  await assert.rejects(api.stepUp(), error => error.kind === 'invalid_response')
})

test('unexpected logout success payload is a protocol error, not confirmed logout', async () => {
  const { createApi } = await load()
  await assert.rejects(createApi(async () => json({ status: 'unknown' })).logout(), error => error.kind === 'invalid_response')
})

test('a late response body cannot turn a timed-out request into success', async () => {
  const { createApi } = await load()
  const response = json(user)
  response.text = () => new Promise(resolve => setTimeout(() => resolve(JSON.stringify(user)), 15))
  await assert.rejects(createApi(async () => response, { timeoutMs: 5 }).me(), error => error.code === 'timeout')
})

test('signup uses typed options and exact empty registration body with same-origin credentials', async () => {
 const {createApi}=await load(),calls=[]
 const options={email_signup_enabled:true,google_signup_enabled:false}
 const target='https://identity.example.test/authorize?state=public-fixture'
 const api=createApi(async(path,init)=>{calls.push({path,init});return json(path.endsWith('/options')?options:{authorization_url:target})})
 assert.deepEqual(await api.authOptions(),options)
 assert.deepEqual(await api.register(),{authorization_url:target})
 assert.equal(calls[0].path,'/api/v1/auth/options');assert.equal(calls[0].init.method,'GET')
 assert.equal(calls[1].path,'/api/v1/auth/register');assert.equal(calls[1].init.method,'POST')
 assert.deepEqual(JSON.parse(calls[1].init.body),{})
 for(const {init} of calls){assert.equal(init.credentials,'same-origin');assert.equal(init.cache,'no-store');assert.equal(init.redirect,'error')}
 assert.equal(new Headers(calls[1].init.headers).get('Content-Type'),'application/json')
})
test('signup rejects malformed availability and unsafe or missing provider redirects',async()=>{
 const {createApi}=await load()
 for(const payload of [{},{email_signup_enabled:'yes',google_signup_enabled:false},{email_signup_enabled:true,google_signup_enabled:'yes'},[],null]){
  await assert.rejects(createApi(async()=>json(payload)).authOptions(),e=>e.kind==='invalid_response')
 }
 assert.deepEqual(await createApi(async()=>json({email_signup_enabled:false,google_signup_enabled:false})).authOptions(),{email_signup_enabled:false,google_signup_enabled:false})
 for(const value of [null,{}, {authorization_url:false}, {authorization_url:'javascript:alert(1)'},{authorization_url:'//identity.example.test/auth'},{authorization_url:'https://user:password@identity.example.test/auth'}]){
  await assert.rejects(createApi(async()=>json(value)).register(),e=>e.kind==='invalid_response')
 }
 await assert.rejects(createApi(async()=>new Response('<html>proxy</html>',{headers:{'Content-Type':'text/html'}})).authOptions(),e=>e.kind==='invalid_response')
})
test('signup preserves unavailable problems and rate-limit retry deadlines',async()=>{
 const {createApi}=await load(),now=10000
 for(const status of [503,429]){
  const api=createApi(async()=>json({code:status===503?'signup_unavailable':'rate_limited',message:'Try later',request_id:'signup-fixture'},status,{'Retry-After':'5'}),{now:()=>now})
  await assert.rejects(api.register(),e=>e.status===status&&e.code===(status===503?'signup_unavailable':'rate_limited')&&e.retryAt===15000&&e.requestId==='signup-fixture')
 }
})
test('signup cancellation reaches transport and rejects a late registration acknowledgement',async()=>{
 const {createApi}=await load(),abort=new AbortController();let finish,signal
 const api=createApi((_path,init)=>{signal=init.signal;return new Promise(r=>{finish=r})})
 const pending=api.register(abort.signal);abort.abort();finish(json({authorization_url:'https://identity.example.test/auth'}))
 await assert.rejects(pending,e=>e.name==='AbortError');assert.equal(signal.aborted,true)
})
