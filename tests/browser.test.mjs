import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { firefox } from 'playwright'
import capture from '../scripts/capture.mjs'
import validate from '../scripts/validate.mjs'
import { ingest, persist } from '../scripts/assets.mjs'
import { publish } from '../scripts/report.mjs'
import { aliases, CaptureError } from '../scripts/safety.mjs'

const fixture = (file) => fs.readFileSync(new URL('./fixtures/' + file, import.meta.url))
const report = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url))
const site = 'https://example.invalid'
const config = {
  url: site + '/',
  name: 'desktop',
  width: 900,
  height: 600,
  maxHeight: 5000,
  limit: 20,
  cap: 1048576,
  steps: 4,
  sections: 2,
  wait: 50,
  origins: [],
  skipped: [],
  declared: false,
}

// Firefox can reject navigation with NS_ERROR_OFFLINE before interception.
// Register a catch-all before opening any page. No request goes to the network.
function serveFixture(route) {
  const request = route.request()
  const { pathname, origin } = new URL(request.url())
  if (origin !== site || request.method() !== 'GET') return route.abort('blockedbyclient')
  if (pathname === '/')
    return route.fulfill({
      contentType: 'text/html',
      body: fixture('page.html'),
      headers: { 'Set-Cookie': 'demo=fixture-private-cookie' },
    })
  if (pathname === '/challenge')
    return route.fulfill({ contentType: 'text/html', body: '<title>Access denied</title>' })
  if (pathname === '/scroll')
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><body style="height:10000px"><script>
        addEventListener('scroll', () => fetch('/limited'), { once: true })
      </script></body>`,
    })
  if (pathname === '/limited')
    return route.fulfill({
      status: 429,
      contentType: 'text/html',
      body: '<title>Too many requests</title>',
    })
  if (pathname === '/invalid.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg>' })
  if (['/mark.svg', '/copy.svg'].includes(pathname))
    return route.fulfill({ contentType: 'image/svg+xml', body: fixture('mark.svg') })
  return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Missing fixture' })
}

async function withPage(context, action) {
  const page = await context.newPage()
  try {
    return await action(page)
  } finally {
    if (!page.isClosed()) await page.close()
  }
}

async function runFixtures(browser) {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false })
  try {
    await context.route(/.*/, serveFixture)
    await context.routeWebSocket(/.*/, (socket) => socket.close())
    for (const [pathname, message] of [
      ['/challenge', /^Access challenge or denial\./],
      ['/limited', /^Navigation failed\. HTTP 429$/],
    ]) {
      await withPage(context, async (page) => {
        await assert.rejects(capture(page, { ...config, url: site + pathname }), (error) => {
          assert.ok(error instanceof CaptureError, error.message)
          assert.match(error.message, message)
          return true
        })
      })
    }
    await withPage(context, async (page) => {
      const run = await capture(page, { ...config, url: site + '/scroll', steps: 12 })
      assert.equal(run.stopReason, 'HTTP 429')
      assert.equal(page.isClosed(), true)
      assert.deepEqual(run.shots, [])
    })
    return await withPage(context, (page) => capture(page, { ...config, click: 'button' }))
  } finally {
    try {
      await context.unrouteAll({ behavior: 'wait' })
    } finally {
      await context.close()
    }
  }
}

test('offline browser fixture, publication and integrity checks', { timeout: 90000 }, async (t) => {
  const cwd = process.cwd()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web assets '))
  t.after(() => {
    process.chdir(cwd)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  // Launch outside the temporary directory so Firefox cannot hold it open on Windows.
  const browser = await firefox.launch()
  let run, assets
  const map = new Map(),
    rejected = [],
    alias = aliases()
  try {
    process.chdir(dir)
    fs.mkdirSync('screenshots')
    run = await runFixtures(browser)
    ingest(run, map, alias)
    const validation = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    try {
      assets = await withPage(validation, (blank) =>
        persist(map, (items) => validate(blank, items), rejected),
      )
    } finally {
      await validation.close()
    }
  } finally {
    await browser.close()
  }
  assert.equal(run.shots.length, 3)
  assert.ok(run.failures.some((f) => f.reason === 'HTTP 404'))
  assert.ok(run.failures.some((f) => f.reason === 'Browser only'))
  assert.equal(assets.length, 2)
  assert.ok(assets.some((a) => a.sources.length >= 2 && a.width === 64))
  assert.ok(assets.some((a) => a.preview))
  assert.ok(rejected.length > 0)
  publish({ url: run.url, runs: [run], assets, rejected })
  for (const file of ['manifest.json', 'manifest.csv', 'unavailable.json', 'catalog.html'])
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /fixture-private|example\.invalid/)
  const check = () => spawnSync(process.execPath, [report, dir], { encoding: 'utf8', timeout: 10000 })
  assert.equal(check().status, 0)
  fs.appendFileSync(assets[0].file, 'corrupt')
  assert.equal(check().status, 1)
})
