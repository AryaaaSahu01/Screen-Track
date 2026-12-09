// Headed desktop regression using existing Playwright/system Chrome only.
// All API/media data is controlled test evidence, never provider/picker proof.
// Set PLAYWRIGHT_MODULE to an already installed runtime; this never installs it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const directory = process.env.SCREEN_TRACK_EVIDENCE ? pathToFileURL(process.env.SCREEN_TRACK_EVIDENCE + '/') : new URL('../../tmp/rendering/', import.meta.url)
const origin = process.env.SCREEN_TRACK_ORIGIN || 'http://127.0.0.1:5173'
await mkdir(directory, { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.SCREEN_TRACK_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: false,
})
const result = { browserVersion: await browser.version(), fixtureEvidence: true, pages: 0, groups: [], measurements: {}, pageErrors: [], consoleErrors: [], requests: [], requestFailures: [], unexpectedMutations: [] }
const personal = { id: '22222222-2222-4222-8222-222222222222', kind: 'personal', name: 'Rendering fixture personal', time_zone: 'UTC', owner_id: '11111111-1111-4111-8111-111111111111', created_at: '2026-12-08T00:00:00Z', role: 'owner' }
const business = { ...personal, id: '33333333-3333-4333-8333-333333333333', kind: 'business', name: 'Long workspace '.repeat(8).slice(0, 120), role: 'reviewer' }
const user = { id: personal.owner_id, email: 'rendering-fixture@example.test', display_name: 'Rendering verification fixture', elevated: false }

// Visible human review must follow the real native window, including resize.
// Fixed viewport contexts are created separately and always closed in finally.
const createDesktopContext = () => browser.newContext({ viewport: null, colorScheme: 'light', reducedMotion: 'reduce' })

async function fixturePage(context, signedIn = true) {
  const page = await context.newPage()
  const pageId = ++result.pages
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => result.pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') result.consoleErrors.push(message.text()) })
  page.on('response', response => {
    const url = new URL(response.url())
    if (url.origin === origin) result.requests.push({ pageId, method: response.request().method(), path: url.pathname, status: response.status() })
  })
  page.on('requestfailed', request => result.requestFailures.push({ pageId, method: request.method(), path: new URL(request.url()).pathname, error: request.failure()?.errorText }))
  await context.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') {
      result.unexpectedMutations.push({ method: route.request().method(), path })
      return route.fulfill({ status: 405, json: { code: 'fixture_read_only', message: 'Rendering fixture must not submit mutations' } })
    }
    const error = { code: 'unauthenticated', message: 'Controlled signed-out fixture', request_id: 'rendering-fixture' }
    if (path === '/api/v1/me/signing-keys') return route.fulfill({ json: { items: [] } })
    if (path === '/api/v1/me') return route.fulfill({ status: signedIn ? 200 : 401, json: signedIn ? user : error })
    if (path === '/api/v1/workspaces') return route.fulfill({ json: { items: [personal, business] } })
    const workspace = [personal, business].find(item => path === `/api/v1/workspaces/${item.id}`)
    return route.fulfill({ status: workspace ? 200 : 404, json: workspace || { ...error, code: 'not_found' } })
  })
  await page.addInitScript(() => {
    window.__renderingAspect = [640, 360]
    window.__renderingStops = 0
    const stop = MediaStreamTrack.prototype.stop
    MediaStreamTrack.prototype.stop = function () { window.__renderingStops++; return stop.call(this) }
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
      const canvas = document.createElement('canvas')
      ;[canvas.width, canvas.height] = window.__renderingAspect
      const drawing = canvas.getContext('2d')
      drawing.fillStyle = '#2d66c3'; drawing.fillRect(0, 0, canvas.width, canvas.height)
      drawing.fillStyle = '#ffffff'; drawing.fillRect(0, 0, canvas.width / 5, canvas.height / 5)
      return canvas.captureStream(1)
    } })
  })
  await page.goto(origin)
  if (signedIn) {
    await page.getByRole('navigation', { name: 'Workspace selection' }).getByRole('button', { name: /Rendering fixture personal/ }).click()
    await page.getByRole('heading', { name: 'Screen preview', exact: true }).waitFor()
  } else await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
  return page
}

async function measure(page) {
  return page.evaluate(() => {
    const properties = ['display', 'position', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'overflowX', 'overflowY', 'flex', 'gridTemplateColumns', 'transform', 'zoom', 'boxSizing', 'objectFit', 'aspectRatio', 'backgroundColor']
    const elements = {}
    for (const selector of ['html', 'body', '#root', '.app-shell', '.app-header', '.workspace-layout', '.workspace-sidebar', '.sidebar-title', '.sidebar-title button', '.workspace-content', '.preview-panel', '.preview-stage', 'video']) {
      const element = document.querySelector(selector)
      if (!element) continue
      const style = getComputedStyle(element)
      elements[selector] = { rect: element.getBoundingClientRect().toJSON(), clientWidth: element.clientWidth, clientHeight: element.clientHeight, scrollWidth: element.scrollWidth, scrollHeight: element.scrollHeight, styles: Object.fromEntries(properties.map(property => [property, style[property]])) }
    }
    const viewport = visualViewport
    return {
      innerWidth, innerHeight, outerWidth, outerHeight, devicePixelRatio,
      screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight },
      visualViewport: viewport && { width: viewport.width, height: viewport.height, scale: viewport.scale, offsetLeft: viewport.offsetLeft, offsetTop: viewport.offsetTop },
      document: { clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight },
      topLevel: window.top === window.self, frames: document.querySelectorAll('iframe').length,
      stylesheets: [...document.styleSheets].map(sheet => ({ path: sheet.href && new URL(sheet.href).pathname, rules: sheet.cssRules.length })),
      elements,
    }
  })
}

async function snapshot(page, label, native = false) {
  await page.evaluate(() => scrollTo(0, 0))
  const measurement = await measure(page)
  measurement.playwrightViewport = page.viewportSize()
  if (native) {
    const cdp = await page.context().newCDPSession(page)
    try {
      const screenshot = await cdp.send('Page.captureScreenshot', { fromSurface: false, captureBeyondViewport: false })
      await writeFile(new URL(`${label}.png`, directory), Buffer.from(screenshot.data, 'base64'))
    } finally { await cdp.detach() }
  } else await page.screenshot({ path: fileURLToPath(new URL(`${label}.png`, directory)), fullPage: true })
  result.measurements[label] = measurement
  await writeFile(new URL(`${label}.json`, directory), JSON.stringify(measurement, null, 2))
  return measurement
}

function fillsDocument(measurement) {
  const { document: doc, elements } = measurement
  assert(doc.scrollWidth <= doc.clientWidth + 1, 'Unintended horizontal document scrolling')
  for (const selector of ['body', '#root', '.app-shell', '.app-header']) {
    const rect = elements[selector].rect
    assert(Math.abs(rect.left) <= 1 && Math.abs(rect.width - doc.clientWidth) <= 1, `${selector} must fill document width`)
  }
  assert(elements['.app-shell'].rect.height >= doc.clientHeight - 1, 'Shell background must cover viewport height')
  assert(measurement.topLevel && measurement.frames === 0, 'Shell must be a top-level document')
  assert.equal(measurement.visualViewport.scale, 1)
}

function followsNativeWindow(measurement) {
  // A no-overflow check also passes a constrained emulated page. Compare its
  // actual native window and require resize deltas below as a separate gate.
  assert(Math.abs(measurement.outerWidth - measurement.innerWidth) <= 32,
    `Native content width must follow window: outer=${measurement.outerWidth}, inner=${measurement.innerWidth}`)
  fillsDocument(measurement)
}

async function windowHandle(page) {
  const pageCDP = await page.context().newCDPSession(page)
  try {
    const { targetInfo } = await pageCDP.send('Target.getTargetInfo')
    return (await browserCDP.send('Browser.getWindowForTarget', { targetId: targetInfo.targetId })).windowId
  } finally { await pageCDP.detach() }
}

async function bounds(windowId, value) {
  await browserCDP.send('Browser.setWindowBounds', { windowId, bounds: value })
  // Native Chrome updates outer/inner metrics asynchronously after window changes.
  await new Promise(resolve => setTimeout(resolve, 350))
}

async function reachable(page, locator) {
  await locator.scrollIntoViewIfNeeded()
  const rect = await locator.boundingBox()
  const viewport = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: innerHeight }))
  assert(rect && rect.x >= -1 && rect.x + rect.width <= viewport.width + 1 && rect.y >= -1 && rect.y + rect.height <= viewport.height + 1, 'Control must be reachable by ordinary document scrolling')
  const receivesPointer = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return element === hit || element.contains(hit)
  })
  assert(receivesPointer, `Control must receive pointer events: ${await locator.innerText()}`)
}

async function exerciseLayout(page, label) {
  assert.equal(await page.locator('.preview-status').innerText(), 'No screen selected')
  fillsDocument(await measure(page))
  for (const name of ['Confirm identity', 'Sign out']) await reachable(page, page.getByRole('button', { name, exact: true }))
  await reachable(page, page.getByRole('button', { name: 'Refresh', exact: true }))
  await reachable(page, page.locator('.preview-footnote'))
  for(const name of ['Start recording','Choose folder','Use browser-private storage','Refresh local recordings'])await reachable(page,page.getByRole('button',{name,exact:true}))
  for(const name of ['Mode','Quality'])await reachable(page,page.getByLabel(name,{exact:true}))
  const longChoice = page.getByRole('navigation', { name: 'Workspace selection' }).getByRole('button', { name: new RegExp(business.name) })
  await longChoice.click()
  await page.getByRole('heading', { level: 1, name: business.name, exact: true }).waitFor()
  fillsDocument(await measure(page))
  await reachable(page, longChoice)
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).waitFor()
  for (const control of [page.getByLabel('Workspace name', { exact: true }), page.getByLabel('Time zone', { exact: true }), page.getByRole('button', { name: 'Create workspace', exact: true }), page.getByRole('button', { name: 'Cancel', exact: true })]) await reachable(page, control)
  await page.getByLabel('Workspace name', { exact: true }).focus()
  await page.keyboard.press('Tab')
  assert.equal(await page.locator(':focus').getAttribute('id'), 'workspace-zone')
  const focus = await page.locator(':focus').evaluate(element => ({ style: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }))
  assert.notEqual(focus.style, 'none')
  assert(parseFloat(focus.width) >= 2)
  fillsDocument(await measure(page))
  await snapshot(page, `${label}-creation`)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('navigation', { name: 'Workspace selection' }).getByRole('button', { name: /Rendering fixture personal/ }).click()
  await page.getByRole('heading', { name: 'Screen preview', exact: true }).waitFor()
  await snapshot(page, `${label}-idle`)
}

let browserCDP
try {
  browserCDP = await browser.newBrowserCDPSession()
  const context = await createDesktopContext()
  try {
    const page = await fixturePage(context)
    const windowId = await windowHandle(page)
    await bounds(windowId, { windowState: 'maximized' })
    const maximized = await snapshot(page, 'native-maximized', true)
    followsNativeWindow(maximized)
    assert.equal(page.viewportSize(), null, 'Native review must not own device-metrics overrides')
    await bounds(windowId, { windowState: 'normal' })
    await bounds(windowId, { left: 40, top: 40, width: 1100, height: 820 })
    const restored = await snapshot(page, 'native-restored', true)
    followsNativeWindow(restored)
    await bounds(windowId, { width: 1400, height: 900 })
    const resized = await snapshot(page, 'native-resized', true)
    followsNativeWindow(resized)
    assert(resized.innerWidth > restored.innerWidth + 100, 'Native resize must expand content')
    assert(Math.abs((resized.innerWidth - restored.innerWidth) - (resized.outerWidth - restored.outerWidth)) <= 2, 'Content resize must track native window delta')
    await bounds(windowId, { windowState: 'maximized' })
    followsNativeWindow(await snapshot(page, 'native-maximized-again', true))
    result.groups.push('Native headed maximize, restore, resize and maximize again')
    if (!process.argv.includes('--native-only')) {
      await exerciseLayout(page, 'native-light')
      await page.emulateMedia({ colorScheme: 'dark' })
      await exerciseLayout(page, 'native-dark')
      followsNativeWindow(await snapshot(page, 'native-dark-maximized', true))
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
      await exerciseLayout(page, 'native-dark-text-200')
      result.groups.push('Native light/dark, long names, creation, keyboard and 200% text')
    }
  } finally { await context.close() }

  if (!process.argv.includes('--native-only')) {
    const forced = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    try {
      const page = await fixturePage(forced)
      await bounds(await windowHandle(page), { windowState: 'maximized' })
      const measurement = await snapshot(page, 'forced-reproduction', true)
      fillsDocument(measurement)
      assert.throws(() => followsNativeWindow(measurement), /Native content width/)
      result.groups.push('Legacy fixed viewport reproduces mismatch despite no horizontal overflow')
    } finally { await forced.close() }

    for (const [width, height] of [[1366, 768], [1536, 864], [1920, 1080], [768, 900], [375, 900]]) {
      for (const colorScheme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' })
        try {
          await exerciseLayout(await fixturePage(context), `css-${width}x${height}-${colorScheme}`)
          result.groups.push(`Controlled CSS viewport ${width}x${height} ${colorScheme}`)
        } finally { await context.close() }
      }
    }

    const mediaContext = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: 'light' })
    try {
      const page = await fixturePage(mediaContext)
      result.media = []
      for (const [width, height] of [[640, 360], [360, 640], [640, 480]]) {
        await page.evaluate(aspect => { window.__renderingAspect = aspect }, [width, height])
        await page.getByRole('button', { name: 'Choose a screen', exact: true }).click()
        await page.waitForFunction(([w, h]) => { const video = document.querySelector('video'); return video.videoWidth === w && video.videoHeight === h }, [width, height])
        assert.equal(await page.locator('.preview-status').innerText(), 'Preview is live')
        const media = await page.locator('video').evaluate(video => ({ width: video.videoWidth, height: video.videoHeight, objectFit: getComputedStyle(video).objectFit, transform: getComputedStyle(video).transform, rect: video.getBoundingClientRect().toJSON() }))
        assert.equal(media.objectFit, 'contain')
        assert.equal(media.transform, 'none')
        const scale = Math.min(media.rect.width / width, media.rect.height / height)
        assert(width * scale <= media.rect.width + 1 && height * scale <= media.rect.height + 1)
        result.media.push(media)
        await snapshot(page, `media-fixture-${width}x${height}`)
        await page.getByRole('button', { name: 'Stop preview', exact: true }).click()
        assert.equal(await page.locator('.preview-status').innerText(), 'No screen selected')
      }
      assert.equal(await page.evaluate(() => window.__renderingStops), 3)
      result.groups.push('Controlled synthetic 16:9, portrait and 4:3 media contain/stop')
    } finally { await mediaContext.close() }

    const signedOut = await browser.newContext({ viewport: null })
    try {
      const page = await fixturePage(signedOut, false)
      await bounds(await windowHandle(page), { windowState: 'maximized' })
      followsNativeWindow(await snapshot(page, 'native-signed-out', true))
      await page.keyboard.press('Tab')
      assert.equal(await page.locator(':focus').innerText(), 'Skip to content')
      await page.keyboard.press('Tab')
      assert.equal(await page.locator(':focus').innerText(), 'Sign in')
      result.groups.push('Controlled signed-out bootstrap, native sizing and keyboard')
    } finally { await signedOut.close() }
  }
  assert.deepEqual(result.pageErrors, [])
  assert.deepEqual(result.unexpectedMutations, [])
  // Development StrictMode cleanup cancels the superseded /me bootstrap.
  // Keep every event and require a successful rehydration on the same page.
  result.expectedCancellations = result.requestFailures.filter(item =>
    item.method === 'GET' && item.path === '/api/v1/me' && item.error === 'net::ERR_ABORTED' &&
    result.requests.some(response => response.pageId === item.pageId && response.path === item.path && [200, 401].includes(response.status)))
  assert.equal(result.expectedCancellations.length, result.requestFailures.length, 'Unexpected failed network request')
  const unexpectedResponses = result.requests.filter(item => item.status >= 400 && !(item.path === '/api/v1/me' && item.status === 401))
  assert.deepEqual(unexpectedResponses, [])
  for (const path of ['/src/index.css', '/src/App.css', '/src/main.tsx']) assert(result.requests.some(item => item.path === path && item.status === 200), `Real asset must load: ${path}`)
  assert(result.consoleErrors.every(message => /401/.test(message)), 'Only expected signed-out HTTP401 console diagnostics allowed')
  result.passed = true
} catch (error) {
  result.passed = false
  result.failure = error.message
  throw error
} finally {
  try { if (browserCDP) await browserCDP.detach() }
  finally {
    await browser.close()
    await writeFile(new URL('results.json', directory), JSON.stringify(result, null, 2))
    console.log(JSON.stringify({ passed: result.passed, groups: result.groups, failure: result.failure, pageErrors: result.pageErrors.length, consoleErrors: result.consoleErrors.length }))
  }
}
