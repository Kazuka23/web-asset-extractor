import { inflateSync } from 'node:zlib'

// Compare only known delivery parameters. Keep the origin, path and asset identity
// in the per-run keyed alias, never in a report field.
export function variantKey(url, alias) {
  if (!url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return
  const u = new URL(url)
  for (const key of ['w', 'h', 'width', 'height', 'dpr', 'q', 'quality']) {
    if (u.searchParams.getAll(key).length === 1 && /^\d+(?:\.\d+)?$/.test(u.searchParams.get(key)))
      u.searchParams.delete(key)
  }
  u.hash = ''
  return alias('size:' + u.href)
}

export function assessAssets(rows) {
  const groups = new Map()
  for (const row of rows) {
    const { width, height } = row
    const keys = new Set(row.sources.map((source) => source.sizeKey).filter(Boolean))
    for (const source of row.sources) delete source.sizeKey
    if (!width || !height || row.format === 'svg') continue
    if (width === 1 && height === 1) {
      row.role = 'possible tracking pixel'
      row.note = '1×1 image. May also be a spacer.'
      continue
    }
    const enlarged = row.sources.some((source) =>
      source.uses.some(({ box }) => box && box[2] >= 2 * width && box[3] >= 2 * height),
    )
    if (enlarged) {
      row.note =
        Math.max(width, height) <= 96
          ? 'Possible low-resolution placeholder'
          : 'Displayed at twice its native dimensions or larger'
    }
    for (const key of keys) {
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(row)
    }
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const largest = group.reduce((a, b) => (a.width * a.height >= b.width * b.height ? a : b))
    const variants = group.filter(
      (r) => Math.abs((r.width * largest.height) / (r.height * largest.width) - 1) <= 0.02,
    )
    if (!variants.some((r) => r.width !== largest.width)) continue
    for (const row of variants) {
      if (row.variantGroup) continue
      row.variantGroup = largest.id
      row.note = [row.note, 'Probable size variant · largest ' + largest.id].filter(Boolean).join(' · ')
    }
  }
}

// Only inspect generated, non-interlaced 8-bit RGB(A) screenshots. For a solid
// color, every reconstructed neighbor is the first pixel or zero at a boundary.
// This lets us check all five PNG filters without storing a second image.
export function solidPNG(bytes) {
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  const channels = bytes[25] === 2 ? 3 : bytes[25] === 6 ? 4 : 0
  const stride = 1 + width * channels
  const length = height * stride
  if (!channels || bytes[24] !== 8 || bytes[28] !== 0 || length > 64 * 1024 * 1024) return
  const chunks = []
  for (let pos = 8; pos + 12 <= bytes.length; ) {
    const size = bytes.readUInt32BE(pos)
    if (pos + size + 12 > bytes.length) return
    if (bytes.toString('ascii', pos + 4, pos + 8) === 'IDAT')
      chunks.push(bytes.subarray(pos + 8, pos + size + 8))
    pos += size + 12
  }
  let pixels
  try {
    pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: length })
  } catch {
    return
  }
  if (pixels.length !== length) return
  for (let y = 0; y < length; y += stride) {
    const filter = pixels[y]
    if (filter > 4) return
    for (let i = 0; i < stride - 1; i++) {
      const color = pixels[1 + (i % channels)]
      const left = i >= channels ? color : 0
      const above = y ? color : 0
      let prediction = 0
      if (filter === 1) prediction = left
      if (filter === 2) prediction = above
      if (filter === 3) prediction = (left + above) >> 1
      if (filter === 4) prediction = left || above
      if (pixels[y + i + 1] !== color - prediction) return false
    }
  }
  return true
}
