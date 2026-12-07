// Optional real-service check. Uses an already installed Playwright runtime;
// this is not an application dependency. Never installs a browser or package.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const realm = JSON.parse(await readFile(new URL('../../server/dev/screen-track-realm.json', import.meta.url), 'utf8'))
const fixtureUser = realm.users.find(user => user.username === (process.env.SCREEN_TRACK_DEV_USER || 'member'))
assert(fixtureUser, 'A declared local development user is required')
const directory = new URL('../../tmp/shell/', import.meta.url)
await mkdir(directory, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.SCREEN_TRACK_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
const events = [], pageErrors = [], consoleErrors = [], creations = []
page.on('pageerror', error => pageErrors.push(error.message))
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
page.on('response', response => {
  const url = new URL(response.url())
  if (url.pathname.startsWith('/api/')) events.push({ method: response.request().method(), path: url.pathname, status: response.status() })
})
page.on('request', request => {
  if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/workspaces') creations.push(request.postDataJSON())
})
try {
  await page.goto('http://localhost:5173/')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByLabel('Username or email').fill(fixtureUser.username)
  await page.getByLabel('Password', { exact: true }).fill(fixtureUser.credentials.find(credential => credential.type === 'password').value)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.getByRole('heading', { name: 'Screen preview', exact: true }).waitFor()
  assert(events.some(event => event.path.endsWith('/auth/login') && event.status === 303))
  assert(events.some(event => event.path.endsWith('/auth/callback') && event.status === 303))
  const cookieFlags = (await context.cookies()).filter(cookie => cookie.name.includes('screen_track')).map(({ name, httpOnly, sameSite }) => ({ name, httpOnly, sameSite }))
  assert(cookieFlags.some(cookie => cookie.httpOnly))
  const name = 'Shell verification ' + new Date().toISOString().replaceAll(':', '-')
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).fill(name)
  await page.getByLabel('Time zone', { exact: true }).fill('Asia/Kolkata')
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
  await page.getByRole('heading', { level: 1, name, exact: true }).waitFor()
  assert.equal(creations.length, 1)
  const workspace = await page.evaluate(async name => {
    const response = await fetch('/api/v1/workspaces', { cache: 'no-store' })
    return (await response.json()).items.find(workspace => workspace.name === name)
  }, name)
  assert.equal(workspace.kind, 'business')
  assert.equal(workspace.role, 'owner')
  const replay = await page.evaluate(async input => {
    const response = await fetch('/api/v1/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
    return { status: response.status, workspace: await response.json() }
  }, creations[0])
  assert.equal(replay.status, 201)
  assert.equal(replay.workspace.id, workspace.id)
  await page.reload()
  await page.getByRole('heading', { level: 1, name, exact: true }).waitFor()
  const keys = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)])
  assert(keys.every(key => key.startsWith('screen-track.workspace:') || key.startsWith('screen-track.creation:')))
  await page.screenshot({ path: fileURLToPath(new URL('real-final-workspace.png', directory)), fullPage: true })
  await page.getByRole('button', { name: 'Confirm identity', exact: true }).click()
  await page.waitForURL(url => url.origin === 'http://localhost:8180')
  await page.getByLabel('Password', { exact: true }).waitFor()
  assert(events.some(event => event.path.endsWith('/auth/step-up') && event.status === 200))
  // Leave the challenge uncompleted; enrolling an authenticator is a human decision.
  await page.goto('http://localhost:5173/')
  await page.getByRole('button', { name: 'Confirm identity', exact: true }).waitFor()
  assert.equal(await page.getByText('Identity confirmed', { exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'You have signed out.' }).waitFor()
  const afterLogout = await page.evaluate(async () => (await fetch('/api/v1/me', { cache: 'no-store' })).status)
  assert.equal(afterLogout, 401)
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(consoleErrors.filter(message => !message.startsWith('Failed to load resource: the server responded with a status of 401')), [])
  const result = { provider: 'real local Keycloak', database: 'screen_track_verified_test (isolated recovery API)', user: fixtureUser.username, workspace, creationUIRequests: 1, sameIDReplay: true, reloadSelection: true, cookieFlags, storageKeys: keys, stepUpNavigation: true, uncompletedChallengeNeverElevated: true, elevatedMFASuccess: 'BLOCKED: human authenticator enrollment required', logoutMeStatus: afterLogout, events, pageErrors, expected401ConsoleEntries: consoleErrors.length }
  await writeFile(new URL('real-final-results.json', directory), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
} finally { await browser.close() }
