import { CaptureError, download, networkDenied, restrictedStatus, web } from './safety.mjs'

export default async function capture(page, cfg) {
  const { width, height, name, limit, cap } = cfg
  const assets = [],
    failures = [],
    warnings = [],
    seen = new Map(),
    pending = new Set(),
    blocked = new Set()
  let total = 0,
    exhausted = false,
    stopped = false
  const shots = []
  const cancellation = new AbortController()
  const signal = cfg.signal ? AbortSignal.any([cfg.signal, cancellation.signal]) : cancellation.signal
  let stopReason, closing, navigationError, snapshot
  const stop = (reason) => {
    if (stopped) return
    stopped = true
    stopReason = reason
    cancellation.abort()
    // Interrupt page.evaluate itself, including its scroll loop and lazy loads.
    // A flag passed to evaluate would be only a snapshot of the previous state.
    closing = page.close().catch(() => {})
  }
  const checkActive = () => {
    if (stopped) throw new CaptureError(stopReason)
    if (signal.aborted) throw new CaptureError('Capture deadline reached.')
  }
  const maxFile = Math.min(cap, 24 * 1024 * 1024)
  const fail = (url, reason) => {
    if (failures.length < limit * 4) failures.push({ url, reason })
    else exhausted = true
  }
  const add = (url, bytes, via, meta = {}) => {
    if (!bytes.length) return fail(url, 'Empty payload')
    if (bytes.length > maxFile || total + bytes.length > cap || assets.length >= limit) {
      exhausted = true
      return
    }
    const item = { url, via, ...meta, base64: bytes.toString('base64') }
    assets.push(item)
    total += bytes.length
    if (url) seen.set(url, item)
    return item
  }
  const observe = async (r) => {
    const url = r.url(),
      kind = r.request().resourceType()
    if (stopped) return
    if (restrictedStatus(r.status())) {
      const reason = 'HTTP ' + r.status()
      if (kind === 'document') navigationError = new CaptureError('Navigation failed. ' + reason)
      fail(url, reason)
      stop(reason)
      return
    }
    if (snapshot) return
    if (!/^https?:/.test(url) || !['image', 'font'].includes(kind) || seen.has(url)) return
    if (!r.ok()) {
      if (r.status() >= 400) {
        blocked.add(url)
        fail(url, 'HTTP ' + r.status())
      }
      return
    }
    if (+r.headers()['content-length'] > maxFile) {
      blocked.add(url)
      fail(url, 'File size limit')
      return
    }
    if (assets.length >= limit || total >= cap) {
      exhausted = true
      return
    }
    try {
      const b = await r.body()
      if (stopped) return
      if (!b.length) {
        blocked.add(url)
        fail(url, 'Empty browser response')
        return
      }
      if (!seen.has(url)) add(url, b, 'browser', { kind })
    } catch (error) {
      if (networkDenied(error)) stop('Network access denied')
      blocked.add(url)
      fail(url, 'Browser body unavailable')
    }
  }
  const listener = (r) => {
    const task = observe(r)
      .catch(() => fail(r.url(), 'Observation failed'))
      .finally(() => pending.delete(task))
    pending.add(task)
  }
  const failed = (request) => {
    if (stopped) return
    const reason = request.failure()?.errorText || ''
    if (networkDenied(new Error(reason))) {
      fail(request.url(), 'Network access denied')
      stop('Network access denied')
      return
    }
    if (['image', 'font'].includes(request.resourceType())) {
      blocked.add(request.url())
      fail(request.url(), 'Browser request failed')
    }
  }
  page.on('response', listener)
  page.on('requestfailed', failed)
  try {
    snapshot = await inspectPage(page, cfg, warnings, checkActive, shots)
    await Promise.allSettled(pending)
    checkActive()
    await collect(snapshot)
  } catch (error) {
    if (!stopped) throw error
  } finally {
    // A denied navigation or failed click can still have active response readers.
    page.off('response', listener)
    page.off('requestfailed', failed)
    await Promise.allSettled(pending)
    await closing
  }
  if (navigationError) throw navigationError
  if (stopped) {
    fail(null, 'Requests stopped')
    warnings.push('Capture stopped. ' + stopReason)
  }
  const dom = snapshot?.dom
  return {
    name,
    width,
    height,
    url: snapshot?.url ?? cfg.url,
    status: snapshot?.response.status(),
    stopped,
    stopReason,
    pageHeight: dom?.pageHeight,
    canvas: dom?.canvas,
    frames: dom?.frames,
    fonts: dom?.fonts ?? [],
    shots,
    assets,
    failures,
    warnings: [...new Set([...warnings, ...(dom?.issues ?? [])])],
  }

  async function collect({ dom }) {
    // Browser redirects do not authorize extra HTTP requests to a new origin.
    const origin = new URL(cfg.url).origin
    const decode = (s) => {
      const i = s.indexOf(',')
      if (i < 0) throw Error('Malformed data URL')
      return /;base64/i.test(s.slice(0, i))
        ? Buffer.from(s.slice(i + 1), 'base64')
        : Buffer.from(decodeURIComponent(s.slice(i + 1)))
    }
    const queue = []
    for (const { url, uses, blob } of dom.rows) {
      if (seen.has(url)) {
        seen.get(url).uses = uses
        continue
      }
      if (blocked.has(url)) continue
      if (url.startsWith('data:') || url.startsWith('blob:')) {
        try {
          add(null, decode(blob || url), blob ? 'blob' : 'embedded', { uses })
        } catch {
          fail(null, 'Unusable data or blob URL')
        }
      } else if (
        url.startsWith(origin + '/') ||
        cfg.origins.some((origin) => url.startsWith(origin + '/'))
      )
        queue.push({ url, uses })
      else fail(url, 'Unfetched external origin')
    }
    for (const { xml, uses, preview, note } of dom.inline)
      add(null, Buffer.from(xml), 'inline', { uses, preview, note })
    if (cfg.declared) {
      while (queue.length && !stopped && !exhausted && !cfg.signal?.aborted) {
        const { url, uses } = queue.shift()
        if (cfg.skipped.includes(url)) {
          fail(url, 'Previously unavailable')
          continue
        }
        try {
          const bytes = await download(
            url,
            [origin, ...cfg.origins],
            Math.min(maxFile, cap - total),
            fetch,
            signal,
          )
          checkActive()
          add(url, bytes, 'declared', { uses })
        } catch (error) {
          if (stopped) break
          if (networkDenied(error)) stop('Network access denied')
          if (restrictedStatus(error.status)) stop(error.message)
          fail(url, error instanceof CaptureError ? error.message : 'Download failed')
        }
      }
    }
    if (cfg.signal?.aborted) {
      stop('Capture deadline reached')
    }
    for (const item of queue)
      fail(item.url, stopped ? 'Requests stopped' : cfg.declared ? 'Budget reached' : 'Browser only')
    if (exhausted) warnings.push('Payload or item limit reached')
  }
}

async function inspectPage(page, cfg, warnings, checkActive, shots) {
  const { width, height, name, limit, cap, sections } = cfg
  checkActive()
  await page.setViewportSize({ width, height })
  checkActive()
  const response = await page.goto(cfg.url, { waitUntil: 'domcontentloaded', timeout: 40000 })
  if (!response?.ok() || !/^https?:/.test(page.url()))
    throw new CaptureError('Navigation failed. HTTP ' + (response?.status() ?? 'unknown'))
  checkActive()
  await page.waitForTimeout(cfg.wait)
  checkActive()
  const gate = () =>
    page.evaluate(
      () =>
        /just a moment|access denied|attention required|verify you are human|captcha/i.test(
          document.title,
        ) ||
        /^(verify you are human|access denied|checking your browser)/i.test(
          document.body?.innerText.trim().slice(0, 120) || '',
        ),
    )
  if (await gate())
    throw new CaptureError('Access challenge or denial. Stop and report the restriction.')
  checkActive()
  if (cfg.click) {
    const el = page.locator(cfg.click)
    if ((await el.count()) !== 1) throw new CaptureError('State selector must match exactly one control')
    checkActive()
    await el.click({ timeout: 5000 })
    checkActive()
    await page.waitForTimeout(cfg.wait)
    checkActive()
    if (web(page.url()).origin !== new URL(response.url()).origin || (await gate()))
      throw new CaptureError('Unexpected navigation or challenge after click')
  }
  checkActive()
  const origin = web(page.url()).origin
  const dom = await page.evaluate(
    async ({ limit, cap, steps }) => {
      const rows = new Map(),
        inline = [],
        heads = [],
        fonts = [],
        issues = [],
        paint = new Set()
      const delay = (t) => new Promise((resolve) => setTimeout(resolve, t))
      const box = (e) => {
        const b = e.getBoundingClientRect()
        return [
          Math.round(b.x + scrollX),
          Math.round(b.y + scrollY),
          Math.round(b.width),
          Math.round(b.height),
        ]
      }
      const label = (e) =>
        (
          e.getAttribute('alt') ||
          e.getAttribute('aria-label') ||
          e.getAttribute('title') ||
          e.id ||
          e.getAttribute('class') ||
          ''
        ).slice(0, 130)
      let size = 0,
        clipped = false
      function record(src, kind, el, base = document.baseURI, extra = {}) {
        if (!src || src.startsWith('#')) return
        let url
        try {
          url = new URL(src, base)
        } catch {
          return
        }
        if (
          !['http:', 'https:', 'blob:', 'data:'].includes(url.protocol) ||
          url.username ||
          url.password
        )
          return
        if (
          url.protocol === 'data:' &&
          !/^data:(image\/|font\/|application\/(font|x-font|octet-stream))/i.test(src)
        )
          return
        if (url.protocol !== 'data:') url.hash = ''
        const key = url.href
        if (key === location.href.split('#')[0]) return
        if (!rows.has(key)) {
          if (rows.size >= limit * 3 || size + key.length > cap) {
            clipped = true
            return
          }
          rows.set(key, { url: key, uses: [] })
          size += key.length
        }
        const uses = rows.get(key).uses
        const use = { kind, label: el ? label(el) : '', box: el ? box(el) : undefined, ...extra }
        if (
          uses.length < 12 &&
          !uses.some(
            (u) => u.kind === kind && u.label === use.label && String(u.box) === String(use.box),
          )
        )
          uses.push(use)
        if (url.pathname === '/_next/image' && url.searchParams.has('url')) {
          const original = url.searchParams.get('url')
          if (
            original?.startsWith('/') &&
            !original.startsWith('//') &&
            !original.includes('/_next/image')
          )
            record(original, 'optimizer source', el, url.origin)
        }
      }
      const urls = (s, fn) => {
        for (const m of (s || '').matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"]+))\s*\)/gi))
          fn(m[1] || m[2] || m[3])
      }
      function imgs() {
        for (const i of document.images) {
          record(i.currentSrc, 'image', i)
          record(i.getAttribute('src'), 'image', i)
        }
      }
      imgs()
      let y = 0
      for (let n = 0; n < steps; n++) {
        scrollTo({ top: y, behavior: 'instant' })
        await delay(160)
        imgs()
        if (y + innerHeight >= document.documentElement.scrollHeight) {
          await delay(220)
          if (y + innerHeight >= document.documentElement.scrollHeight) break
        }
        y += Math.floor(innerHeight * 0.8)
      }
      if (scrollY + innerHeight + 5 < document.documentElement.scrollHeight)
        issues.push('Scroll limit reached before the end')
      scrollTo({ top: 0, behavior: 'instant' })
      await Promise.race([
        Promise.allSettled([document.fonts.ready, ...Array.from(document.images, (i) => i.decode())]),
        delay(2200),
      ])
      await delay(250)
      imgs()
      for (const i of document.images) {
        if (i.getBoundingClientRect().width && i.currentSrc && !i.naturalWidth)
          issues.push('Undecoded image')
      }
      const roots = [document]
      let count = 0
      for (const root of roots) {
        for (const e of root.querySelectorAll(root === document ? 'body,body *' : '*')) {
          if (++count > 15000) {
            clipped = true
            break
          }
          if (e.shadowRoot) roots.push(e.shadowRoot)
          const tag = e.localName
          if (tag === 'img' || (tag === 'source' && e.parentElement?.localName === 'picture')) {
            record(e.currentSrc, 'image', e)
            record(e.getAttribute('src'), 'image', e)
            // Keep the largest declared candidate as well as the browser's selected variant.
            const candidates = [
              ...(e.srcset || '').matchAll(/(?:^|,\s*)([^\s,]+)\s+([\d.]+)[wx]/g),
            ].sort((a, b) => +b[2] - a[2])
            if (candidates[0]) record(candidates[0][1], 'srcset', e)
          }
          if (tag === 'video') record(e.poster, 'poster', e)
          if (tag === 'image' || tag === 'use')
            record(e.getAttribute('href') || e.getAttribute('xlink:href'), 'svg image', e)
          if (tag === 'svg' && !e.ownerSVGElement) {
            const serializer = new XMLSerializer()
            const xml = serializer.serializeToString(e)
            let preview, note
            const css = getComputedStyle(e)
            if (css.display === 'none' && e.querySelector('symbol')) note = 'Hidden symbol definitions'
            else if (/<use\b|var\(/.test(xml)) {
              // Preserve the original and only enrich an independent catalog preview.
              const copy = e.cloneNode(true)
              let resolved = 0
              for (const u of e.querySelectorAll('use')) {
                const id = u.getAttribute('href') || u.getAttribute('xlink:href') || ''
                if (!id.startsWith('#')) continue
                const target = root.getElementById(id.slice(1))
                if (!target || e.contains(target) || copy.querySelectorAll('defs').length >= 24) continue
                const defs = document.createElementNS(e.namespaceURI, 'defs')
                defs.append(target.cloneNode(true))
                copy.prepend(defs)
                resolved++
              }
              for (const [, key] of xml.matchAll(/var\(\s*(--[\w-]+)/g)) {
                const value = css.getPropertyValue(key)
                if (value) {
                  copy.style.setProperty(key, value)
                  resolved++
                }
              }
              if (resolved) {
                copy.style.color = css.color
                const derived = serializer.serializeToString(copy)
                if (size + derived.length + xml.length < cap) {
                  preview = derived
                  size += derived.length
                }
              }
              note = preview
                ? 'Page dependencies included in preview only'
                : 'Check SVG references or page styles'
            }
            if (inline.length < limit && size + xml.length < cap) {
              inline.push({
                xml,
                preview,
                note,
                uses: [
                  {
                    label: label(e),
                    kind: xml.includes('__lottie') ? 'animation frame' : 'inline SVG',
                    box: box(e),
                  },
                ],
              })
              size += xml.length
            } else clipped = true
          }
          if (/^(h1|h2|h3|section|footer|article)$/.test(tag)) {
            const b = box(e)
            if (b[2] && b[3] && b[0] < innerWidth && b[0] + b[2] > 0) heads.push({ y: b[1], label: tag })
          }
          if (e.ownerSVGElement) continue
          for (const pseudo of [null, '::before', '::after']) {
            const style = getComputedStyle(e, pseudo)
            if (pseudo && ['none', 'normal'].includes(style.content)) continue
            for (const prop of [
              'backgroundImage',
              'maskImage',
              'borderImageSource',
              'content',
              'listStyleImage',
            ]) {
              const val = style[prop]
              if (!val?.includes('url(')) continue
              const k = prop + val
              if (paint.has(k)) continue
              paint.add(k)
              urls(val, (src) =>
                record(
                  src,
                  pseudo ? 'decoration' : prop === 'backgroundImage' ? 'background' : 'decoration',
                  e,
                ),
              )
            }
          }
        }
      }
      for (const icon of document.querySelectorAll('link[rel~="icon"],link[rel="apple-touch-icon"]'))
        record(icon.href, 'icon', icon)
      function rules(list, base) {
        for (const r of list) {
          if (r.type === CSSRule.FONT_FACE_RULE) {
            const s = r.style,
              face = [s.fontFamily, s.fontWeight || 'normal', s.fontStyle || 'normal'].join(' ')
            urls(s.getPropertyValue('src'), (url) => record(url, 'font', null, base, { label: face }))
          } else if (r.cssRules) rules(r.cssRules, base)
        }
      }
      for (const sheet of document.styleSheets) {
        try {
          rules(sheet.cssRules, sheet.href || document.baseURI)
        } catch {
          issues.push('Unreadable CSS rules')
        }
      }
      for (const f of document.fonts) fonts.push({ status: f.status })
      for (const item of rows.values()) {
        if (!item.url.startsWith('blob:')) continue
        try {
          const b = await (await fetch(item.url)).blob()
          if (b.size * 1.4 + size > cap) throw Error('Blob limit')
          item.blob = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result)
            reader.onerror = reject
            reader.readAsDataURL(b)
          })
          size += item.blob.length
        } catch {
          issues.push('Blob unavailable')
        }
      }
      if (clipped) issues.push('Discovery limit reached')
      return {
        rows: [...rows.values()],
        inline,
        heads,
        fonts,
        issues,
        pageHeight: document.documentElement.scrollHeight,
        canvas: document.querySelectorAll('canvas').length,
        frames: document.querySelectorAll('iframe').length,
      }
    },
    { limit, cap, steps: cfg.steps },
  )
  checkActive()
  if (web(page.url()).origin !== origin || (await gate()))
    throw new CaptureError('Unexpected navigation or challenge')
  checkActive()
  const screenshot = async (file, clip, label) => {
    checkActive()
    const path = 'screenshots/' + name + '-' + file + '.png'
    try {
      await page.screenshot({
        path,
        fullPage: true,
        clip,
        animations: 'disabled',
        timeout: 30000,
        scale: 'css',
      })
    } catch (error) {
      if (networkDenied(error)) throw error
      checkActive()
      warnings.push('Screenshot failed')
      return
    }
    shots.push({ path, clip, label })
  }
  if (dom.pageHeight <= cfg.maxHeight) await screenshot('full', undefined, 'Full page')
  else warnings.push('Full capture exceeds height limit')
  const anchors = [{ y: 0, label: 'Opening' }]
  for (const h of dom.heads.sort((a, b) => a.y - b.y)) {
    if (h.y > anchors.at(-1).y + height * 0.6) anchors.push(h)
  }
  if (anchors.length < 2 && dom.pageHeight > height * 1.25)
    anchors.push({ y: dom.pageHeight - height, label: 'Closing' })
  for (const a of anchors.slice(0, sections)) {
    const y = Math.max(0, Math.min(a.y - 40, dom.pageHeight - height))
    await screenshot(
      'section-' + shots.length,
      { x: 0, y, width, height: Math.min(height, dom.pageHeight) },
      a.label,
    )
  }
  return { response, dom, url: page.url() }
}
