import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const script = (name) => fileURLToPath(new URL('../scripts/' + name + '.mjs', import.meta.url))
const fixture = (name) => fs.readFileSync(new URL('./fixtures/' + name, import.meta.url))
const html = fixture('page.html')
const mark = fixture('mark.svg')

test(
  'CLI uses Firefox, verifies both views and stops before a second view on 429',
  { timeout: 120000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset cli '))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const requests = []
    const server = createServer((req, res) => {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname
      requests.push({ pathname, cookie: req.headers.cookie })
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      )
      if (pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'demo=fixture-private-cookie' })
        return res.end(html)
      }
      if (pathname === '/mark.svg' || pathname === '/copy.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
        return res.end(mark)
      }
      // Only the extractor's secondary fetch selects the 5000px picture candidate.
      res.writeHead(pathname === '/wide.svg' ? 429 : 404, { 'Content-Type': 'text/plain' })
      res.end('Unavailable')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    })
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    // Use a real subprocess and keep this event loop free to serve its requests.
    const run = (name, ...args) =>
      exec(process.execPath, [script(name), ...args], {
        cwd: dir,
        timeout: 50000,
        windowsHide: true,
      })
    const read = (folder, file) => fs.readFileSync(path.join(dir, folder, file), 'utf8')
    const options = ['--sections', '0', '--steps', '1', '--wait', '50']
    const full = 'both views'
    const { stdout, stderr } = await run('extract', url, full, ...options, '--browser-only')
    assert.ok(stdout.includes(fs.realpathSync(path.join(dir, full))))
    assert.doesNotMatch(stdout + stderr, /fixture-private|127\.0\.0\.1/)
    const manifest = JSON.parse(read(full, 'manifest.json'))
    assert.equal(manifest.browser, 'firefox')
    assert.deepEqual(
      manifest.runs.map((r) => [r.name, r.shots.length, r.width]),
      [
        ['desktop', 1, 1440],
        ['mobile', 1, 390],
      ],
    )
    const original = manifest.assets.find((asset) => asset.width === 64)
    assert.ok(original)
    assert.deepEqual(fs.readFileSync(path.join(dir, full, original.file)), mark)
    assert.deepEqual(
      new Set(original.sources.map((source) => source.view)),
      new Set(['desktop', 'mobile']),
    )
    assert.ok(requests.some((r) => r.pathname === '/mark.svg'))
    assert.ok(!requests.some((r) => r.pathname === '/wide.svg'))
    for (const file of ['manifest.json', 'manifest.csv', 'catalog.html', 'unavailable.json'])
      assert.doesNotMatch(read(full, file), /fixture-private|127\.0\.0\.1/)
    await run('report', full)

    requests.length = 0
    const partial = 'restricted'
    await assert.rejects(run('extract', url, partial, ...options), { code: 2 })
    const limited = JSON.parse(read(partial, 'manifest.json'))
    assert.deepEqual(
      limited.runs.map((r) => r.name),
      ['desktop'],
    )
    assert.equal(limited.runs[0].stopReason, 'HTTP 429')
    assert.equal(requests.filter((r) => r.pathname === '/').length, 1)
    assert.deepEqual(
      requests.filter((r) => r.pathname === '/wide.svg'),
      [{ pathname: '/wide.svg', cookie: undefined }],
    )
    await run('report', partial)
  },
)
