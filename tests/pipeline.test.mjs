import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import capture from '../scripts/capture.mjs'
import { ingest, persist } from '../scripts/assets.mjs'
import { publish } from '../scripts/report.mjs'
import { aliases } from '../scripts/safety.mjs'

const report = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url))
const svg = fs.readFileSync(new URL('./fixtures/mark.svg', import.meta.url))
// Two pixels matching the mountain and sun in mark.svg.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNQyEh+OUEbAAhhApBGXKNnAAAAAElFTkSuQmCC',
  'base64',
)
const site = 'https://example.invalid'
const config = {
  url: site + '/private-path',
  name: 'desktop',
  width: 2,
  height: 1,
  sections: 0,
  steps: 1,
  limit: 10,
  cap: 1048576,
  maxHeight: 10,
  declared: false,
  origins: [],
  skipped: [],
}

function tempCapture(t) {
  const cwd = process.cwd()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'original fixture '))
  t.after(() => {
    process.chdir(cwd)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  fs.mkdirSync('screenshots')
  return () => spawnSync(process.execPath, [report, dir], { encoding: 'utf8', timeout: 10000 })
}

// Simulate browser events and a DOM snapshot. The Firefox suite runs the actual page.
function fixturePage({
  status = 200,
  assetStatus = 200,
  challenge = false,
  body = async () => svg,
} = {}) {
  const page = new EventEmitter()
  const link = site + '/mark.svg?token=private-query'
  const uses = [{ label: 'private-label', kind: 'image', box: [0, 0, 64, 48] }]
  return Object.assign(page, {
    close: async () => {
      page.closed = true
    },
    setViewportSize: async () => {},
    waitForTimeout: async () => {},
    url: () => config.url,
    goto: async () => {
      page.emit('response', {
        url: () => link,
        request: () => ({ resourceType: () => 'image' }),
        status: () => assetStatus,
        ok: () => assetStatus === 200,
        body,
        headers: () => ({}),
      })
      return { status: () => status, ok: () => status === 200 }
    },
    evaluate: async (_fn, data) =>
      data
        ? {
            rows: [
              { url: link, uses },
              { url: site + '/other.svg?key=private-query', uses },
            ],
            inline: [],
            heads: [],
            fonts: [],
            issues: [],
            pageHeight: 1,
            canvas: 0,
            frames: 0,
          }
        : challenge,
    screenshot: async ({ path }) => fs.writeFileSync(path, png, { flag: 'wx' }),
  })
}

test('offline pipeline preserves exact bytes, omits secrets and detects corruption', async (t) => {
  const check = tempCapture(t)
  const alias = aliases(),
    map = new Map(),
    rejected = []
  const run = await capture(fixturePage(), config)
  ingest(run, map, alias)
  const assets = await persist(
    map,
    async (items) => items.map(() => ({ validation: 'fixture', width: 64, height: 48 })),
    rejected,
  )
  assert.equal(assets.length, 1)
  assert.deepEqual(fs.readFileSync(assets[0].file), svg)
  assert.deepEqual(assets[0].sources[0].uses[0].box, [0, 0, 64, 48])
  publish({ url: alias(config.url), runs: [run], assets, rejected })
  assert.equal(run.shots[0].quality, undefined)
  assert.equal(check().status, 0)
  assert.doesNotMatch(fs.readFileSync('catalog.html', 'utf8'), /href="assets\/svg\//)
  for (const file of ['manifest.json', 'manifest.csv', 'unavailable.json', 'catalog.html']) {
    const content = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(content, /private-|example\.invalid/)
  }
  for (const file of [
    assets[0].file,
    run.shots[0].path,
    'manifest.csv',
    'catalog.html',
    'unavailable.json',
  ]) {
    const original = fs.readFileSync(file)
    if (file === 'unavailable.json') fs.writeFileSync(file, '[]')
    else fs.appendFileSync(file, 'corrupted')
    assert.equal(check().status, 1, file)
    fs.writeFileSync(file, original)
  }
  assert.equal(check().status, 0)
})

test('challenge, denial and failed navigation do not create evidence', async (t) => {
  tempCapture(t)
  for (const status of [401, 403, 429, 503])
    await assert.rejects(capture(fixturePage({ status }), config), new RegExp('HTTP ' + status))
  await assert.rejects(capture(fixturePage({ challenge: true }), config), /challenge/)
  assert.deepEqual(fs.readdirSync('screenshots'), [])
})

test('redirects never expand secondary request scope', async (t) => {
  tempCapture(t)
  const page = fixturePage()
  page.url = () => 'http://127.0.0.1/'
  const evaluate = page.evaluate
  page.evaluate = async (fn, data) => {
    const dom = await evaluate(fn, data)
    if (data) dom.rows = [{ url: page.url() + 'internal.png', uses: [] }]
    return dom
  }
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(svg))
  const run = await capture(page, { ...config, declared: true })
  assert.equal(fetchMock.mock.callCount(), 0)
  assert.ok(run.failures.some((f) => f.reason === 'Unfetched external origin'))
})

test('denied navigation drains response readers and detaches only capture listeners', async () => {
  let finished = false
  const page = fixturePage({
    status: 429,
    body: async () => {
      await new Promise((resolve) => setImmediate(resolve))
      finished = true
      throw new Error('response interrupted')
    },
  })
  const existing = () => {}
  page.on('response', existing)
  page.on('requestfailed', existing)
  await assert.rejects(capture(page, config), { message: 'Navigation failed. HTTP 429' })
  assert.equal(finished, true)
  assert.deepEqual(page.listeners('response'), [existing])
  assert.deepEqual(page.listeners('requestfailed'), [existing])
})

test('a transport error stays distinct from an HTTP rejection or a challenge', async () => {
  const page = fixturePage()
  const offline = new Error('NS_ERROR_OFFLINE at ' + site + '/challenge')
  page.goto = async () => {
    throw offline
  }
  await assert.rejects(capture(page, config), (error) => error === offline)
  assert.equal(page.listenerCount('response'), 0)
  assert.equal(page.listenerCount('requestfailed'), 0)
})

test('rate-limited asset stops secondary requests and is recorded', async (t) => {
  tempCapture(t)
  const page = fixturePage({ assetStatus: 429 })
  const evaluate = t.mock.method(page, 'evaluate')
  const run = await capture(page, { ...config, declared: true })
  assert.equal(evaluate.mock.callCount(), 0)
  assert.equal(page.closed, true)
  assert.deepEqual(run.shots, [])
  assert.equal(run.stopped, true)
  assert.ok(run.failures.some((f) => f.reason === 'HTTP 429'))
  assert.ok(run.failures.some((f) => f.reason === 'Requests stopped'))
  assert.equal(run.assets.length, 0)
})

function deny(page, reason) {
  if (reason === 'HTTP 429') {
    page.emit('response', {
      url: () => site + '/limited',
      status: () => 429,
      request: () => ({ resourceType: () => 'fetch' }),
    })
  } else {
    page.emit('requestfailed', {
      url: () => site + '/denied',
      failure: () => ({ errorText: reason }),
    })
  }
}

test('a restriction during scrolling closes the page before any further capture', async (t) => {
  tempCapture(t)
  for (const reason of ['HTTP 429', 'net::ERR_NETWORK_ACCESS_DENIED', 'NS_ERROR_OFFLINE']) {
    const page = fixturePage()
    let steps = 0
    page.evaluate = async (_fn, data) => {
      if (!data) return false
      while (!page.closed && steps < data.steps) {
        steps++
        deny(page, reason)
        await new Promise((resolve) => setImmediate(resolve))
      }
      throw new Error('page closed during evaluation')
    }
    const run = await capture(page, { ...config, steps: 5, declared: true })
    assert.equal(steps, 1)
    assert.equal(run.stopped, true)
    assert.equal(run.stopReason, reason === 'HTTP 429' ? reason : 'Network access denied')
    assert.deepEqual(run.shots, [])
    assert.equal(page.listenerCount('response'), 0)
    assert.equal(page.listenerCount('requestfailed'), 0)
  }
})

test('secondary requests stop at the first denial and retain earlier screenshots', async (t) => {
  tempCapture(t)
  for (const reason of ['HTTP 429', 'EACCES', 'during fetch']) {
    const page = fixturePage()
    const evaluate = page.evaluate
    page.evaluate = async (fn, data) => {
      const dom = await evaluate(fn, data)
      if (data) dom.rows = ['/first.svg', '/second.svg'].map((path) => ({ url: site + path, uses: [] }))
      return dom
    }
    const request = t.mock.method(globalThis, 'fetch', async (_url, options) => {
      if (reason === 'HTTP 429') return new Response(null, { status: 429 })
      if (reason === 'EACCES') throw new Error('fetch failed', { cause: { code: reason } })
      deny(page, 'net::ERR_NETWORK_ACCESS_DENIED')
      return new Response(svg)
    })
    const run = await capture(page, { ...config, name: reason.replaceAll(' ', '-'), declared: true })
    assert.equal(request.mock.callCount(), 1)
    if (reason === 'during fetch') assert.equal(request.mock.calls[0].arguments[1].signal.aborted, true)
    request.mock.restore()
    assert.equal(page.closed, true)
    assert.equal(run.stopped, true)
    assert.equal(run.shots.length, 1)
    assert.equal(run.assets.filter((asset) => asset.via === 'declared').length, 0)
  }
})

test('an expired view stops before screenshots and secondary downloads', async (t) => {
  tempCapture(t)
  await assert.rejects(
    capture(fixturePage(), { ...config, declared: true, signal: AbortSignal.abort() }),
    /deadline/,
  )
  assert.deepEqual(fs.readdirSync('screenshots'), [])
})

test('offline verification rejects paths through directory links', (t) => {
  const check = tempCapture(t)
  const dir = process.cwd()
  fs.mkdirSync('inside')
  fs.writeFileSync('inside/fixture.png', png)
  const run = {
    name: 'desktop',
    shots: [{ path: 'screenshots/fixture.png' }],
    failures: [],
    warnings: [],
  }
  fs.writeFileSync(run.shots[0].path, png)
  const before = process.exitCode
  try {
    publish({ url: 'test', runs: [run], assets: [], rejected: [] })
  } finally {
    process.exitCode = before
  }
  assert.equal(check().status, 2)
  fs.renameSync('screenshots', 'original')
  fs.symlinkSync(
    path.join(dir, 'inside'),
    'screenshots',
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert.equal(check().status, 1)
})
