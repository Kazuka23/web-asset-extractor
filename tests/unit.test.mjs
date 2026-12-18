import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { aliases, download, networkDenied, summary, web } from '../scripts/safety.mjs'
import { ingest, hash } from '../scripts/assets.mjs'

const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')
const cli = fileURLToPath(new URL('../scripts/extract.mjs', import.meta.url))
const site = 'https://example.invalid'
const secret = 'fixture-private-value'

test('CLI errors disclose no secrets and do not create an output directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extract test '))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const out = path.join(root, 'output')
  for (const args of [
    ['https://account:' + secret + '@example.invalid', out],
    ['file:///' + secret, out],
    [site + '?token=' + secret, out],
    [site, out, '--limit', '0'],
    [site, out, '--origin', site + '/' + secret],
    [site + '/' + secret, out],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env: { ...process.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' },
      timeout: 10000,
    })
    assert.equal(result.status, 1)
    assert.ok(result.stderr.length > 0 && result.stderr.length < 500)
    assert.ok(!result.stderr.includes(secret))
    assert.equal(fs.existsSync(out), false)
  }
  assert.equal(spawnSync(process.execPath, [cli, '--help']).status, 0)
  fs.mkdirSync(out)
  fs.writeFileSync(path.join(out, 'existing'), 'original')
  const collision = spawnSync(process.execPath, [cli, site, out], {
    encoding: 'utf8',
    env: { ...process.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' },
  })
  assert.equal(collision.status, 1)
  assert.match(collision.stderr, /new output directory/)
  assert.equal(fs.readFileSync(path.join(out, 'existing'), 'utf8'), 'original')
})

test('network denial is reported before launching a browser', () => {
  for (const variable of ['WEB_ASSET_EXTRACTOR_OFFLINE', 'CODEX_SANDBOX_NETWORK_DISABLED']) {
    const env = { ...process.env, [variable]: '1' }
    const result = spawnSync(
      process.execPath,
      [cli, site, path.join(os.tmpdir(), 'unused-' + process.pid)],
      {
        encoding: 'utf8',
        env,
      },
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /network disabled/i)
    assert.ok(!result.stderr.includes(site))
  }
})

test('help identifies the default browser and installation command', () => {
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /Default browser: Firefox/)
  assert.match(result.stdout, /npx playwright install firefox/)
})

test('download guard checks canonical origins, credentials and redirects', async () => {
  let calls = 0
  const fake = async (url, options) => {
    calls++
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers, undefined)
    return new Response(null, { status: 302, headers: { location: site + '/elsewhere' } })
  }
  for (const url of [
    site + '.other/x',
    site + '/?access_token=x',
    site + '/?access_key=x',
    site + '/?privateKey=x',
    'https://a:b@example.invalid/',
    'file:///x',
  ]) {
    await assert.rejects(download(url, [site], 20, fake))
  }
  assert.equal(calls, 0)
  await assert.rejects(download(site, [site], 20, fake), /HTTP 302/)
  assert.equal(calls, 1)
  assert.equal(web(site + ':443').origin, site)
})

test('download limits include chunked responses and rate limits', async () => {
  await assert.rejects(
    download(site, [site], 3, async () => new Response('test')),
    /size limit/,
  )
  await assert.rejects(
    download(site, [site], 3, async () => new Response(null, { status: 429 })),
    /HTTP 429/,
  )
  assert.equal((await download(site, [site], 4, async () => new Response('test'))).toString(), 'test')
  assert.ok(networkDenied(new Error('net::ERR_NETWORK_ACCESS_DENIED')))
  assert.ok(!summary(new Error(secret)).includes(secret))
})

test('distinct source aliases survive deduplication without raw URLs or labels', () => {
  const svg = read('./fixtures/mark.svg')
  const bytes = Buffer.from(svg)
  const alias = aliases()
  const map = new Map()
  const run = {
    name: 'desktop',
    failures: [],
    assets: ['a', 'b'].map((key) => ({
      url: site + '/' + secret + '/' + key,
      via: 'browser',
      base64: bytes.toString('base64'),
      uses: [{ kind: 'image', label: secret, box: [0, 0, 64, 48] }],
    })),
  }
  ingest(run, map, alias)
  assert.equal(map.size, 1)
  const item = map.get(hash(bytes))
  assert.equal(item.format, 'svg')
  assert.equal(item.sources.length, 2)
  assert.notEqual(item.sources[0].url, item.sources[1].url)
  assert.ok(!JSON.stringify(item.sources).includes(secret))
  assert.equal(alias('a'), alias('a'))
  assert.notEqual(alias('a'), aliases()('a'))
  assert.equal(run.assets, undefined)
})

test('embedded media retain their parent, HTML is rejected', () => {
  const inner = Buffer.from(read('./fixtures/mark.svg')).toString('base64')
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,' +
    inner +
    '"/></svg>'
  const run = {
    name: 'mobile',
    failures: [],
    assets: [svg, '<html>error</html>'].map((text) => ({
      url: null,
      via: 'inline',
      base64: Buffer.from(text).toString('base64'),
    })),
  }
  const map = new Map()
  ingest(run, map, aliases())
  const [parent, child] = [...map.values()]
  assert.equal(child.sources[0].parent, parent.id)
  assert.equal(run.failures.length, 1)
})
