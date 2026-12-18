export default async function validate(page, items) {
  // Decode in a fresh, network-blocked page. SVGs are parsed as XML and loaded only as images.
  const blank = await page.context().newPage()
  try {
    await blank.route('**/*', (route) => route.abort())
    const timer = setTimeout(() => blank.close().catch(() => {}), 60000)
    try {
      return await blank.evaluate(async (items) => {
        const results = []
        for (const { base64, format } of items) {
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
          try {
            if (['woff', 'woff2', 'otf', 'ttf'].includes(format)) {
              await new FontFace('ExtractCheck', bytes).load()
              results.push({ validation: 'font decoded' })
              continue
            }
            let viewBox
            if (format === 'svg') {
              const doc = new DOMParser().parseFromString(
                new TextDecoder().decode(bytes),
                'image/svg+xml',
              )
              if (doc.documentElement.localName !== 'svg' || doc.querySelector('parsererror'))
                throw Error('Malformed SVG')
              const box = doc.documentElement.getAttribute('viewBox')
              if (box && box.length < 120 && /^[0-9eE.,+\s-]+$/.test(box)) viewBox = box
            }
            const img = new Image()
            const type = 'image/' + ({ svg: 'svg+xml', jpg: 'jpeg', ico: 'x-icon' }[format] || format)
            const u = URL.createObjectURL(new Blob([bytes], { type }))
            try {
              img.src = u
              await img.decode()
              results.push({
                validation: 'decoded',
                width: img.naturalWidth,
                height: img.naturalHeight,
                viewBox,
              })
            } finally {
              URL.revokeObjectURL(u)
            }
          } catch {
            results.push({ error: 'Media decoding failed' })
          }
        }
        return results
      }, items)
    } finally {
      clearTimeout(timer)
    }
  } finally {
    await blank.close()
  }
}
