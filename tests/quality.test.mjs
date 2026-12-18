import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { aliases } from '../scripts/safety.mjs'
import { ingest, persist, hash } from '../scripts/assets.mjs'
import { assessAssets, solidPNG, variantKey } from '../scripts/quality.mjs'
import { publish } from '../scripts/report.mjs'

const solid = fs.readFileSync(new URL('./fixtures/solid.png', import.meta.url))
const report = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url))
function workspace(t) {
  const cwd = process.cwd()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality checks '))
  t.after(() => {
    process.chdir(cwd)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  return () => spawnSync(process.execPath, [report, dir], { encoding: 'utf8', timeout: 10000 })
}

test('original 2×5 RGB fixture uses all five filters, identical shots retain their hashes', (t) => {
  const verify = workspace(t)
  assert.equal(solidPNG(solid), true)
  assert.equal(solidPNG(solid.subarray(0, 33)), undefined)
  fs.mkdirSync('screenshots')
  const shots = ['desktop-full', 'desktop-section-1'].map((name) => {
    const file = 'screenshots/' + name + '.png'
    fs.writeFileSync(file, solid)
    return { path: file }
  })
  const run = { name: 'desktop', warnings: [], failures: [], shots }
  const before = process.exitCode
  try {
    publish({ url: 'test', runs: [run], assets: [], rejected: [] })
  } finally {
    process.exitCode = before
  }
  assert.match(shots[0].quality, /Possibly blank/)
  assert.match(shots[1].quality, /Identical to screenshots\/desktop-full/)
  for (const shot of shots) assert.equal(shot.sha256, hash(solid))
  assert.equal(verify().status, 2)
  assert.match(fs.readFileSync('catalog.html', 'utf8'), /Identical to/)
})

test('size groups require shared identity and similar proportions, and exclude vectors', () => {
  const alias = aliases()
  assert.equal(variantKey('https://', alias), undefined)
  const make = (id, w, h, item = 'private-id', format = 'png') => ({
    id,
    width: w,
    height: h,
    format,
    sources: [
      {
        sizeKey: variantKey('https://example.invalid/i?item=' + item + '&w=' + w, alias),
        uses: [{ box: [0, 0, 400, 300] }],
      },
    ],
  })
  const rows = [
    make('small', 32, 24),
    make('largest', 800, 600),
    make('crop', 120, 60),
    make('other', 40, 30, 'different'),
    make('vector', 32, 24, 'private-id', 'svg'),
    make('pixel', 1, 1, 'gif', 'gif'),
  ]
  assessAssets(rows)
  assert.equal(rows[0].variantGroup, 'largest')
  assert.equal(rows[1].variantGroup, 'largest')
  assert.match(rows[0].note, /placeholder/)
  for (const r of rows.slice(2)) assert.equal(r.variantGroup, undefined)
  assert.equal(rows[4].note, undefined)
  assert.match(rows[5].role, /possible tracking pixel/)
  assert.doesNotMatch(JSON.stringify(rows), /private-id|sizeKey|example.invalid/)
})

test('interrupted view with media but no screenshots publishes a verifiable partial report', async (t) => {
  const verify = workspace(t)
  const alias = aliases(),
    map = new Map()
  const run = {
    name: 'mobile',
    stopped: true,
    shots: [],
    failures: [],
    warnings: ['Requests stopped'],
    assets: [
      {
        base64: solid.toString('base64'),
        url: 'https://example.invalid/private',
        via: 'browser',
        uses: [{ kind: 'icon', box: [0, 0, 2, 5] }],
      },
    ],
  }
  ingest(run, map, alias)
  const assets = await persist(map, async () => [{ width: 2, height: 5 }], [])
  assert.equal(assets[0].role, 'icon candidate')
  assert.deepEqual(fs.readFileSync(assets[0].file), solid)
  publish({ url: 'test', partial: true, runs: [run], assets, rejected: [] })
  const result = verify()
  assert.equal(result.status, 0)
  assert.match(result.stderr, /Partial capture/)
  assert.match(fs.readFileSync('catalog.html', 'utf8'), /Partial capture/)
  fs.appendFileSync(assets[0].file, 'changed')
  assert.equal(verify().status, 1)
})
