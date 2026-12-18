import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { aliases } from './safety.mjs'
import { assessAssets, variantKey } from './quality.mjs'
export const hash = (b) => createHash('sha256').update(b).digest('hex')
function identify(b) {
  const sig = b.toString('latin1', 0, 4)
  if (b.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'png'
  if (sig === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (/<svg[\s>]/i.test(b.toString('utf8', 0, 4096))) return 'svg'
  if (b.toString('hex', 0, 3) === 'ffd8ff') return 'jpg'
  if (sig === 'GIF8') return 'gif'
  if (b.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(b.toString('ascii', 8, 32))) return 'avif'
  if (sig.startsWith('BM')) return 'bmp'
  return new Map([
    ['wOF2', 'woff2'],
    ['wOFF', 'woff'],
    ['OTTO', 'otf'],
    ['\x00\x01\x00\x00', 'ttf'],
    ['\x00\x00\x01\x00', 'ico'],
  ]).get(sig)
}
function role(format, url, uses) {
  if (['woff', 'woff2', 'ttf', 'otf'].includes(format)) return 'font'
  let filename = ''
  try {
    filename = decodeURIComponent(new URL(url).pathname.split('/').pop())
  } catch {}
  const s = (filename + ' ' + uses.map((u) => u.label + ' ' + u.kind).join(' '))
    .toLowerCase()
    .replace(/[_-]/g, ' ')
  if (/\blogo\b|wordmark|brandmark/.test(s)) return 'logo'
  if (uses.some((u) => u.kind === 'icon')) return 'icon candidate'
  if (/mascot|character|avatar|travell?er|person|portrait|protagonist/.test(s))
    return 'character candidate'
  if (/decoration|ornament|confetti|divider|sparkle|flourish|pattern/.test(s)) return 'decoration'
  if (/background|scenery|landscape|\bbg\b/.test(s)) return 'background'
  if (/illustrat|hero|drawing|artwork|animation frame/.test(s)) return 'illustration candidate'
  if (
    /icon|favicon|glyph/.test(s) ||
    uses.some((u) => u.box?.[2] > 0 && u.box[2] <= 64 && u.box[3] <= 64)
  )
    return 'icon candidate'
  return format === 'svg' ? 'vector' : 'image'
}
export function ingest(run, map, alias = aliases()) {
  const accept = (bytes, url, via, uses = [], parent = null) => {
    const sha256 = hash(bytes),
      format = identify(bytes)
    if (!format) {
      run.failures.push({ url, reason: 'Unrecognized signature or HTML', via })
      return
    }
    const source = {
      view: run.name,
      url: alias(url),
      sizeKey: variantKey(url, alias),
      via,
      uses: uses.map(({ kind, box }) => ({ kind, box })),
      parent,
    }
    if (map.has(sha256)) {
      const r = map.get(sha256)
      if (!r.sources.some((s) => JSON.stringify(s) === JSON.stringify(source))) r.sources.push(source)
      if (uses.length && ['vector', 'image'].includes(r.role)) r.role = role(format, url, uses)
      return
    }
    const id = sha256.slice(0, 20)
    map.set(sha256, {
      id,
      sha256,
      format,
      bytes: bytes.length,
      role: role(format, url, uses),
      sources: [source],
      data: bytes,
    })
    if (format === 'svg' && !parent) {
      for (const [, head, data] of bytes
        .toString()
        .matchAll(/data:((?:image|font)\/[\w.+-]+(?:;[^"',\s)]*)?),([^"'\s)]+)/gi)) {
        try {
          accept(
            /;base64/i.test(head) ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data)),
            null,
            'embedded',
            [],
            id,
          )
        } catch {
          run.failures.push({ url, reason: 'Malformed SVG subresource' })
        }
      }
    }
  }
  for (const a of run.assets) {
    const b = Buffer.from(a.base64, 'base64')
    accept(b, a.url, a.via, a.uses)
    const row = map.get(hash(b))
    if (row && a.note && !row.note) {
      row.note = a.note
      row.previewData = a.preview
    }
  }
  delete run.assets
  run.url = alias(run.url)
  for (const failure of run.failures) failure.url = alias(failure.url)
}
export async function persist(map, check, failures) {
  const rows = []
  let batch = [],
    size = 0
  async function flush() {
    if (!batch.length) return
    const verified = await check(
      batch.map((r) => ({ base64: r.data.toString('base64'), format: r.format })),
    )
    if (verified.length !== batch.length) throw Error('Validation result missing')
    for (const [i, r] of batch.entries()) {
      const v = verified[i]
      if (v.error) {
        for (const source of r.sources) delete source.sizeKey
        failures.push({ sources: r.sources, reason: v.error, sha256: r.sha256 })
        continue
      }
      const dir = 'assets/' + r.format
      fs.mkdirSync(dir, { recursive: true })
      const file = dir + '/' + r.id + '.' + r.format
      fs.writeFileSync(file, r.data, { flag: 'wx' })
      if (r.previewData) {
        fs.mkdirSync('previews', { recursive: true })
        r.preview = 'previews/' + r.id + '.svg'
        r.previewHash = hash(r.previewData)
        fs.writeFileSync(r.preview, r.previewData, { flag: 'wx' })
      }
      delete r.previewData
      delete r.data
      rows.push({ ...r, ...v, file })
    }
    batch = []
    size = 0
  }
  for (const r of map.values()) {
    if (size + r.bytes > 10 * 1024 * 1024) await flush()
    batch.push(r)
    size += r.bytes
  }
  await flush()
  assessAssets(rows)
  return rows.sort((a, b) => a.role.localeCompare(b.role) || b.bytes - a.bytes)
}
