// Run with the existing Playwright MCP browser_run_code_unsafe filename argument.
// All /api responses here are controlled fixtures, not proof of provider or MFA behavior.
async (rootPage, options = {}) => {
  const assert = (value, message = 'Assertion failed') => { if (!value) throw new Error(message) }
  assert.equal = (actual, expected) => assert(actual === expected, `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  assert.deepEqual = (actual, expected) => assert.equal(JSON.stringify(actual), JSON.stringify(expected))
  const appOrigin = options.origin || 'http://localhost:5173'
  const directory = options.evidenceDirectory || 'C:/Users/working buddy/Desktop/project 2/tmp/shell'
  const context = await rootPage.context().browser().newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' })
  const page = await context.newPage()
  const A = '11111111-1111-4111-8111-111111111111'
  const B = '44444444-4444-4444-8444-444444444444'
  const P = '22222222-2222-4222-8222-222222222222'
  const W = '33333333-3333-4333-8333-333333333333'
  const C = '66666666-6666-4666-8666-666666666666'
  const Z = '77777777-7777-4777-8777-777777777777'
  const users = { [A]: { id: A, email: 'fixture-a@example.test', display_name: 'Fixture account A', elevated: false }, [B]: { id: B, email: 'fixture-b@example.test', display_name: 'Fixture account B', elevated: false } }
  const personal = { id: P, kind: 'personal', name: 'Fixture personal', time_zone: 'UTC', owner_id: A, created_at: '2026-12-07T00:00:00Z', role: 'owner' }
  const business = { ...personal, id: W, kind: 'business', name: 'Fixture business', role: 'member' }
  const accountBWorkspace = { ...personal, id: Z, owner_id: B, name: 'Fixture B workspace' }
  const model = { account: null, meStatus: 0, logoutStatus: 204, detailStatus: 0, createStatus: 201, elevated: false, empty: false, delayDetail: false, delayCreate: false, rows: [personal, business] }
  const calls = []
  const pageErrors = []
  const consoleErrors = []
  const passed = []
  let releaseDetail, releaseCreate
  const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve }); return { promise, release } }
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('dialog', dialog => dialog.accept())
  const error = status => ({ code: status === 403 ? 'forbidden' : status === 404 ? 'not_found' : status === 409 ? 'conflict' : status === 429 ? 'rate_limited' : status === 401 ? 'unauthenticated' : 'internal', message: status >= 500 ? 'Fixture internal detail must not appear' : `Fixture rejected request (${status}).`, request_id: 'fixture-request-1234' })
  await context.route('**/api/v1/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const record = { path, query: url.search, method: request.method(), navigation: request.isNavigationRequest(), body: request.postDataJSON() }
    calls.push(record)
    const json = (body, status = 200, headers = {}) => route.fulfill({ status, json: body, headers })
    if (path === '/api/v1/auth/login') return route.fulfill({ contentType: 'text/html', body: '<h1>Controlled provider fixture</h1><p>Document-navigation fixture only; no provider redirect is proven here.</p>' })
    if (path === '/api/v1/recordings/summary') return json({ visible_business_sessions: 0 })
    if (path === '/api/v1/me/signing-keys') return json({ items: [] })
    if (path === '/api/v1/me') return model.meStatus ? json(error(model.meStatus), model.meStatus) : model.account ? json({ ...users[model.account], elevated: model.elevated }) : json(error(401), 401)
    if (path === '/api/v1/auth/logout') { if (model.logoutStatus === 204) { model.account = null; return route.fulfill({ status: 204 }) } return json(error(model.logoutStatus), model.logoutStatus) }
    if (path === '/api/v1/auth/step-up') return json({ authorization_url: appOrigin+'/fixture-provider' })
    if (path === '/api/v1/workspaces' && request.method() === 'GET') {
      if (model.account === B) return json({ items: [accountBWorkspace] })
      if (model.empty) return json({ items: [] })
      return json(url.searchParams.has('cursor') ? { items: model.rows.filter(row => row.id !== P) } : { items: [personal], next_cursor: P })
    }
    if (path === '/api/v1/workspaces' && request.method() === 'POST') {
      const data = record.body
      if (model.delayCreate) { const gate = deferred(); releaseCreate = gate.release; await gate.promise }
      if (model.createStatus !== 201) return json({ ...error(model.createStatus), ...(model.createStatus === 403 && model.stepUpRequired ? { code: 'step_up_required', message: 'Confirm identity to retry this fixture action.' } : {}) }, model.createStatus, model.createStatus === 429 ? { 'Retry-After': '2' } : {})
      const result = { ...business, id: C, name: data.name, time_zone: data.time_zone, role: 'owner' }
      model.rows = model.rows.filter(row => row.id !== C).concat(result)
      return json(result, 201)
    }
    if(path.endsWith('/recordings'))return json({items:[]})
    if(path.endsWith('/calendar'))return json({month:url.searchParams.get('month'),time_zone:'UTC',days:[]})
    if (path.endsWith('/' + W) && model.delayDetail) { const gate = deferred(); releaseDetail = gate.release; await gate.promise }
    if (model.detailStatus && path.endsWith('/' + W)) return json(error(model.detailStatus), model.detailStatus)
    const id = path.split('/').pop()
    const row = id === Z ? accountBWorkspace : model.rows.find(row => row.id === id)
    return row ? json(row.id === W ? { ...row, role: 'reviewer' } : row) : json(error(404), 404)
  })
  await context.route('**/fixture-provider', route => route.fulfill({ contentType: 'text/html', body: '<h1>Controlled provider fixture</h1><p>This does not prove real OIDC or MFA.</p>' }))
  await page.addInitScript(() => {
    const original = MediaStreamTrack.prototype.stop
    window.__fixtureStops = 0
    MediaStreamTrack.prototype.stop = function () { window.__fixtureStops++; return original.call(this) }
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
      if (window.__fixtureCaptureDenied) throw new DOMException('Fixture cancellation', 'NotAllowedError')
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180
      canvas.getContext('2d').fillRect(0, 0, 320, 180)
      return canvas.captureStream(1)
    } })
  })
  const go = async () => { await page.goto(appOrigin+'/'); await page.getByRole('main').waitFor() }
  const heading = name => page.getByRole('heading', { level: 1, name, exact: true }).or(page.locator('.content-heading').filter({hasText:name}).getByRole('heading',{level:1}))
  const choice = name => ({click:async()=>{const select=page.getByLabel('Workspace',{exact:true});await select.selectOption({label:(await select.locator('option').allTextContents()).find(label=>label.startsWith(name+' · '))})}})
  const accountSignal = async () => { await page.evaluate(() => { const channel = new BroadcastChannel('screen-track.session'); channel.postMessage('session-changed'); channel.close() }) }
  const posts = () => calls.filter(call => call.path === '/api/v1/workspaces' && call.method === 'POST')
  const until = async (predicate, label) => { for (let i = 0; i < 100; i++) { if (predicate()) return; await page.waitForTimeout(20) } throw new Error('Timed out: ' + label) }
  try {
    await go()
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
    await page.keyboard.press('Tab')
    assert.equal(await page.locator(':focus').innerText(), 'Skip to content')
    await page.keyboard.press('Tab')
    assert.equal(await page.locator(':focus').innerText(), 'Sign in')
    await page.keyboard.press('Enter')
    await heading('Controlled provider fixture').waitFor()
    assert(calls.some(call => call.path.endsWith('/auth/login') && call.navigation))
    passed.push('Signed-out bootstrap, keyboard focus and full-document login (controlled provider)')

    model.account = A
    await go()
    await heading(personal.name).waitFor()
    assert(calls.some(call => call.query.includes('cursor=' + P)))
    await choice(business.name).click()
    await heading(business.name).waitFor()
    assert.equal(await page.locator('.role-badge').textContent(), 'reviewer')
    assert.equal(await heading(business.name).evaluate(element => element === document.activeElement), true)
    await page.reload()
    await heading(business.name).waitFor()
    const storageKeys = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)])
    assert(storageKeys.every(key => key.startsWith('screen-track.workspace:') || key.startsWith('screen-track.creation:') || key==='screen-track.theme'), 'Only allowed account-scoped data is persisted')
    passed.push('Callback rehydration, all-page pagination, fresh effective role and reload selection')

    await page.evaluate(({ A, Z }) => localStorage.setItem('screen-track.workspace:' + A, Z), { A, Z })
    await go()
    await heading('Choose a workspace').waitFor()
    assert.equal(await page.evaluate(A => localStorage.getItem('screen-track.workspace:' + A), A), null)
    await choice(personal.name).click()
    await heading(personal.name).waitFor()
    for (const status of [403, 404]) {
      model.detailStatus = status
      await choice(business.name).click()
      await heading(status === 403 ? 'Workspace access denied' : 'Workspace unavailable').waitFor()
      assert.equal(await page.getByRole('heading', { name: 'Screen preview', exact: true }).count(), 0)
    }
    model.detailStatus = 0
    passed.push('Invalid persisted selection, denied/missing workspace and old-preview removal')

    model.delayDetail = true
    await choice(business.name).click()
    await until(() => releaseDetail, 'delayed detail request')
    await choice(personal.name).click()
    await heading(personal.name).waitFor()
    releaseDetail(); model.delayDetail = false
    await page.waitForTimeout(100)
    assert.equal(await heading(business.name).count(), 0)
    passed.push('Rapid workspace switching discards deliberately delayed responses')

    await page.locator('details.preview-disclosure > summary').click()
    await page.evaluate(() => { window.__fixtureCaptureDenied = true })
    await page.getByRole('button', { name: 'Choose a screen', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: 'cancelled or denied' }).waitFor()
    await page.evaluate(() => { window.__fixtureCaptureDenied = false })
    await page.getByRole('button', { name: 'Choose a screen', exact: true }).click()
    await page.getByRole('status').filter({ hasText: 'Preview is live' }).waitFor()
    await choice(business.name).click()
    await heading(business.name).waitFor()
    assert((await page.evaluate(() => window.__fixtureStops)) > 0)
    passed.push('Capture denial, local synthetic preview and stream cleanup on workspace change')

    await page.getByLabel('Workspace',{exact:true}).selectOption('create')
    await heading('New business workspace').waitFor()
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    assert.equal(await page.locator(':focus').getAttribute('id'), 'workspace-name')
    await page.getByLabel('Workspace name', { exact: true }).fill('Fixture creation')
    await page.getByLabel('Time zone', { exact: true }).fill('UTC')
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await heading('New business workspace').waitFor()
    assert.equal(await page.getByLabel('Workspace name', { exact: true }).inputValue(), 'Fixture creation')
    model.createStatus = 503
    model.delayCreate = true
    const before = posts().length
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    await until(() => releaseCreate, 'pending creation')
    await page.getByRole('button', { name: 'Creating workspace…', exact: true }).evaluate(button => { button.click(); button.click() })
    assert.equal(posts().length, before + 1)
    releaseCreate(); model.delayCreate = false
    await page.getByRole('button', { name: 'Retry creation', exact: true }).waitFor()
    assert(!(await page.locator('body').innerText()).includes('Fixture internal detail'))
    const requestId = posts().at(-1).body.request_id
    model.createStatus = 201
    await page.getByRole('button', { name: 'Retry creation', exact: true }).click()
    await heading('Fixture creation').waitFor()
    assert.equal(posts().at(-1).body.request_id, requestId)
    await page.getByRole('status').filter({ hasText: 'Workspace created.' }).waitFor()
    passed.push('Inline validation/focus, draft revalidation, duplicate protection and idempotent 503 retry')

    await page.getByLabel('Workspace',{exact:true}).selectOption('create')
    await page.getByLabel('Workspace name', { exact: true }).fill('Fixture throttled')
    model.createStatus = 429
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    const retry = page.getByRole('button', { name: 'Retry creation', exact: true })
    await retry.waitFor()
    assert.equal(await retry.isDisabled(), true)
    const throttledId = posts().at(-1).body.request_id
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Retry creation' && !button.disabled))
    model.createStatus = 409
    await retry.click()
    await page.getByRole('alert').filter({ hasText: '(409)' }).waitFor()
    assert.equal(posts().at(-1).body.request_id, throttledId)
    model.createStatus = 403
    await retry.click()
    await page.getByRole('alert').filter({ hasText: '(403)' }).waitFor()
    assert.equal(await page.locator('.workspace-form').getByRole('button', { name: 'Confirm identity', exact: true }).count(), 0)
    model.stepUpRequired = true
    await retry.click()
    await page.locator('.workspace-form').getByRole('button', { name: 'Confirm identity', exact: true }).click()
    await heading('Controlled provider fixture').waitFor()
    model.elevated = true
    model.createStatus = 201
    const countBeforeCallback = posts().length
    await go()
    await heading('New business workspace').waitFor()
    assert.equal(await page.getByLabel('Workspace name', { exact: true }).inputValue(), 'Fixture throttled')
    assert.equal(posts().length, countBeforeCallback)
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    await heading('Fixture throttled').waitFor()
    assert.equal(posts().at(-1).body.request_id, throttledId)
    passed.push('429 wait, conflict/ordinary denial, step-up navigation and stable draft retry after controlled callback')

    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 1000 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      await page.screenshot({ path: `${directory}/fixture-shell-${width}.png`, fullPage: true })
    }
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.waitForFunction(()=>getComputedStyle(document.documentElement).colorScheme==='dark')
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark')
    await page.screenshot({ path: `${directory}/fixture-shell-dark.png`, fullPage: true })
    passed.push('Desktop/tablet/narrow layouts without horizontal overflow, dark theme and reduced motion')

    const contrast = (foreground, background) => {
      const luminance = hex => {
        let value=hex.trim().replace('#','');if(value.length===3)value=[...value].map(c=>c+c).join('')
        const channels = value.match(/../g).map(channel => parseInt(channel, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
      }
      const a = luminance(foreground), b = luminance(background)
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    }
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await page.waitForFunction(expected=>getComputedStyle(document.documentElement).colorScheme===expected,colorScheme)
      const tokens = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement)
        return Object.fromEntries(['text', 'muted', 'danger', 'surface', 'page', 'action', 'action-text'].map(name => [name, style.getPropertyValue('--' + name)]))
      })
      for (const foreground of ['text', 'muted', 'danger']) {
        for (const background of ['surface', 'page']) assert(contrast(tokens[foreground], tokens[background]) >= 4.5, `${colorScheme} ${foreground}/${background} contrast`)
      }
      assert(contrast(tokens['action-text'], tokens.action) >= 4.5, 'Action contrast')
    }
    await page.getByLabel('Workspace',{exact:true}).selectOption('create')
    await page.getByLabel('Workspace name', { exact: true }).fill('Valid name')
    await page.getByLabel('Time zone', { exact: true }).fill('invalid-zone')
    const invalidPosts = posts().length
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    assert.equal(await page.locator(':focus').getAttribute('id'), 'workspace-zone')
    assert.equal(posts().length, invalidPosts)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    const usefulFocus = await page.locator(':focus').evaluate(element => element.tagName !== 'BODY')
    assert(usefulFocus, 'Cancel restores useful focus')
    const originalRows = [...model.rows]
    const originalDisplayName = users[A].display_name
    users[A].display_name = 'A long display name '.repeat(20)
    model.rows = model.rows.map(row => row.id === W ? { ...row, name: '長'.repeat(120) } : row).concat(Array.from({ length: 52 }, (_, i) => ({ ...business, id: `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, '0')}`, name: `Fixture additional ${i}` })))
    await go()
    await page.locator('#workspace-select option[value]:not([value=""]):not([value="create"]):not([value="join"])').last().waitFor({state:'attached'})
    assert.equal(await page.locator('#workspace-select option[value]:not([value=""]):not([value="create"]):not([value="join"])').count(), 55)
    for (const width of [1024, 375]) {
      await page.setViewportSize({ width, height: 1000 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.evaluate(() => { document.documentElement.style.fontSize = '' })
    model.rows = originalRows; users[A].display_name = originalDisplayName
    await page.setViewportSize({ width: 1440, height: 1000 })
    await go()
    await heading('Fixture throttled').waitFor()
    passed.push('Light/dark text and action contrast, field-error/Cancel focus, 55 workspaces, long text and 200% text size')

    await page.getByLabel('Workspace',{exact:true}).selectOption('create')
    await page.getByLabel('Workspace name', { exact: true }).fill('Must not cross accounts')
    model.delayCreate = true
    releaseCreate = null
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    await until(() => releaseCreate, 'late old-account creation')
    model.account = B
    await accountSignal()
    await heading(accountBWorkspace.name).waitFor()
    releaseCreate(); model.delayCreate = false
    await page.waitForTimeout(100)
    assert(!(await page.locator('body').innerText()).includes('Must not cross accounts'))
    assert(!(await page.locator('body').innerText()).includes('Fixture account A'))
    assert.equal(await page.evaluate(A => sessionStorage.getItem('screen-track.creation:' + A), A), null)
    passed.push('Account-change signal clears old scoped state and rejects delayed old-account creation')

    const peer = await context.newPage()
    peer.on('pageerror', error => pageErrors.push(error.message))
    await peer.goto(appOrigin+'/')
    await peer.locator('.content-heading').filter({hasText:accountBWorkspace.name}).getByRole('heading',{level:1}).waitFor()
    await peer.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
    model.account = B
    await peer.goto(appOrigin+'/')
    await heading(accountBWorkspace.name).waitFor()
    await peer.close()
    passed.push('Actual second tab logout and callback restoration propagate through non-persistent session messages')

    model.logoutStatus = 503
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await heading('Sign-out could not be confirmed').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Sign in', exact: true }).count(), 0)
    assert.equal(await heading(accountBWorkspace.name).count(), 0)
    model.logoutStatus = 204
    await page.getByRole('button', { name: 'Retry sign out', exact: true }).click()
    await page.getByRole('status').filter({ hasText: 'You have signed out.' }).waitFor()
    passed.push('Failed logout remains unconfirmed, scoped data clears, successful retry signs out')

    model.meStatus = 503
    await go()
    await heading('We couldn’t check your session').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Sign in', exact: true }).count(), 0)
    model.meStatus = 0; model.account = A
    await page.getByRole('button', { name: 'Check session again', exact: true }).click()
    await heading(personal.name).waitFor()
    model.meStatus = 401
    await accountSignal()
    await page.getByRole('status').filter({ hasText: 'Your session has expired.' }).waitFor()
    model.meStatus = 0; model.account = A; model.empty = true
    await go()
    await heading('Create your first workspace').waitFor()
    passed.push('Unavailable backend recovery, expired session clearing and real empty UI')
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors.filter(message => !message.startsWith('Failed to load resource: the server responded with a status of')), [])
    const result = { label: 'CONTROLLED NETWORK AND SYNTHETIC CAPTURE FIXTURES; no claim of real provider/MFA', passed, pageErrors, expectedRejectedRequests: consoleErrors.length, calls }
    return result
  } catch (error) {
    throw new Error(`${error.message}\nFixture stage: ${passed.length}; URL: ${page.url()}; body: ${(await page.locator('body').innerText()).slice(0, 1200)}; last requests: ${JSON.stringify(calls.slice(-5))}`)
  } finally { await context.close() }
}
