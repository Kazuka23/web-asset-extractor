import fs from 'node:fs'
import path from 'node:path'
import capture from './capture.mjs'
import validate from './validate.mjs'
import { ingest, persist } from './assets.mjs'
import { publish } from './report.mjs'
import { aliases, CaptureError, summary, web } from './safety.mjs'

const usage =
  'node extract.mjs URL OUTPUT [--browser firefox|chromium|webkit|chrome|msedge] [--view both|desktop|mobile] [--sections 6] [--steps 45] [--wait 750] [--limit 250] [--mb 40] [--max-height 30000] [--click CSS] [--origin https://cdn.example.org] [--browser-only]\nDefault browser: Firefox (install with npx playwright install firefox).'
const maxima = { sections: 30, steps: 150, wait: 15000, limit: 1500, mb: 100, 'max-height': 50000 }

function parse(args) {
  if (args.length < 2 || !args[1] || args[1].startsWith('--')) throw new CaptureError(usage)
  const url = web(args.shift()).href
  const out = path.resolve(args.shift())
  const options = {
    browser: 'firefox',
    view: 'both',
    sections: 6,
    steps: 45,
    wait: 750,
    limit: 250,
    mb: 40,
    'max-height': 30000,
    click: '',
  }
  const origins = []
  let declared = true
  while (args.length) {
    const flag = args.shift()
    if (flag === '--browser-only') {
      declared = false
      continue
    }
    if (!args.length || !flag.startsWith('--')) throw new CaptureError(usage)
    const key = flag.slice(2)
    const value = args.shift()
    if (key === 'origin') {
      const origin = web(value)
      if (origin.href !== origin.origin + '/') throw new CaptureError('Expected a bare HTTP(S) origin.')
      origins.push(origin.origin)
      continue
    }
    if (!Object.hasOwn(options, key)) throw new CaptureError(usage)
    if (Object.hasOwn(maxima, key)) {
      const min = ['sections', 'wait'].includes(key) ? 0 : 1
      if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > maxima[key])
        throw new CaptureError('Out of range: ' + flag)
      options[key] = Number(value)
    } else options[key] = value
  }
  if (
    !['desktop', 'mobile', 'both'].includes(options.view) ||
    !['chromium', 'firefox', 'webkit', 'chrome', 'msedge'].includes(options.browser)
  )
    throw new CaptureError(usage)
  return {
    ...options,
    url,
    out,
    origins,
    declared,
    cap: options.mb * 1048576,
    maxHeight: options['max-height'],
  }
}

async function launch(browser) {
  let pw
  try {
    pw = await import('playwright')
  } catch {
    throw new CaptureError('Install Playwright in the skill directory. See README.md.')
  }
  const branded = ['chrome', 'msedge'].includes(browser)
  const engine = branded ? 'chromium' : browser
  const opts = engine === 'chromium' ? { chromiumSandbox: true } : {}
  if (branded) opts.channel = browser
  try {
    return await pw[engine].launch(opts)
  } catch {
    throw new CaptureError(
      'Cannot start ' + browser + '. Check browser installation and sandbox permissions.',
    )
  }
}

async function main(args) {
  if (args.includes('--help')) return console.log(usage)
  const cfg = parse(args)
  if (fs.existsSync(cfg.out)) throw new CaptureError('Choose a new output directory.')
  if (
    process.env.CODEX_SANDBOX_NETWORK_DISABLED === '1' ||
    process.env.WEB_ASSET_EXTRACTOR_OFFLINE === '1'
  )
    throw new CaptureError(
      'Network disabled by the environment. Offline report verification remains available.',
    )
  const browser = await launch(cfg.browser)
  const alias = aliases()
  const runs = [],
    rejected = [],
    map = new Map(),
    skipped = []
  const contexts = { serviceWorkers: 'block', acceptDownloads: false }
  let partial = false
  try {
    fs.mkdirSync(path.dirname(cfg.out), { recursive: true, mode: 0o700 })
    fs.mkdirSync(cfg.out, { mode: 0o700 })
    process.chdir(cfg.out)
    console.log('Output directory:', fs.realpathSync('.').replace(/[\x00-\x1f\x7f]/g, '?'))
    fs.mkdirSync('screenshots')
    for (const [name, width, height] of [
      ['desktop', 1440, 960],
      ['mobile', 390, 844],
    ]) {
      if (cfg.view !== 'both' && cfg.view !== name) continue
      const controller = new AbortController()
      let context, timer
      try {
        context = await browser.newContext(contexts)
        timer = setTimeout(() => {
          controller.abort()
          context.close().catch(() => {})
        }, 180000)
        const page = await context.newPage()
        const run = await capture(page, {
          ...cfg,
          name,
          width,
          height,
          skipped,
          signal: controller.signal,
        })
        if (!run.shots.length) {
          if (!run.assets.length)
            throw new CaptureError(
              run.stopReason || 'No screenshots. Enable sections or check the height limit.',
            )
          run.warnings.push('No screenshots saved. Review available media separately.')
          partial = true
        }
        skipped.push(...run.failures.map((f) => f.url).filter(Boolean))
        ingest(run, map, alias)
        runs.push(run)
        console.log(
          name,
          run.status,
          run.shots.length,
          'screenshots,',
          map.size,
          'unique candidates so far',
        )
        if (run.stopped) {
          partial = true
          break
        }
      } catch (error) {
        if (!runs.length) throw error
        rejected.push({ view: name, reason: summary(error) })
        partial = true
        break
      } finally {
        clearTimeout(timer)
        await context?.close()
      }
    }
    const check = await browser.newContext({ ...contexts, offline: true })
    try {
      const page = await check.newPage()
      const assets = await persist(map, (items) => validate(page, items), rejected)
      if (!assets.length && !runs.some((run) => run.shots.length))
        throw new CaptureError('No screenshots or decodable media available.')
      publish({
        url: alias(cfg.url),
        browser: cfg.browser,
        partial,
        created: new Date().toISOString(),
        runs,
        assets,
        rejected,
      })
      if (partial) {
        console.error('Partial capture. Inspect unavailable.json before using the results.')
        process.exitCode = 2
      }
    } finally {
      await check.close()
    }
  } finally {
    await browser.close()
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(summary(error))
  process.exitCode = 1
})
