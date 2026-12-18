import fs from 'node:fs'
import { hash } from './assets.mjs'
import { solidPNG } from './quality.mjs'
import { fileURLToPath } from 'node:url'
const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const csv = (arr) =>
  arr
    .map(
      (s) =>
        '"' +
        String(s ?? '')
          .replace(/^[\s]*[=+\-@]/, "'$&")
          .replaceAll('"', '""') +
        '"',
    )
    .join(',')
const label = (a) => a.sources.flatMap((s) => s.uses).find((u) => u.label)?.label || a.role
const dimensions = (a) =>
  a.viewBox ? 'viewBox ' + a.viewBox : a.width ? a.width + ' × ' + a.height : ''
function table(m) {
  return (
    [
      csv([
        'id',
        'role',
        'label',
        'format',
        'dimensions',
        'bytes',
        'local',
        'views',
        'methods',
        'URLs',
        'parents',
        'sha256',
        ...(m.qualityChecked ? ['quality / notes', 'variant group'] : []),
      ]),
      ...m.assets.map((a) => {
        const join = (k) => [...new Set(a.sources.map((s) => s[k]).filter(Boolean))].join(' | ')
        return csv([
          a.id,
          a.role,
          label(a),
          a.format,
          dimensions(a),
          a.bytes,
          a.file,
          join('view'),
          join('via'),
          join('url'),
          join('parent'),
          a.sha256,
          ...(m.qualityChecked ? [a.note, a.variantGroup] : []),
        ])
      }),
    ].join('\r\n') + '\r\n'
  )
}
function findings(m) {
  return [
    ...m.rejected,
    ...m.runs.flatMap((r) =>
      [...r.failures, ...r.warnings.map((reason) => ({ reason }))].map((f) => ({ ...f, view: r.name })),
    ),
  ]
}
export function publish(m) {
  m.qualityChecked = true
  const seen = new Map()
  const shots = m.runs.flatMap((r) => r.shots)
  for (const run of m.runs)
    for (const s of run.shots) {
      const b = fs.readFileSync(s.path)
      if (b.toString('hex', 0, 8) !== '89504e470d0a1a0a' || !b.readUInt32BE(16) || !b.readUInt32BE(20))
        throw Error('Invalid screenshot ' + s.path)
      Object.assign(s, { width: b.readUInt32BE(16), height: b.readUInt32BE(20), sha256: hash(b) })
      const previous = seen.get(s.sha256)
      const blank = previous ? previous.blank : solidPNG(b)
      const notes = []
      if (blank) notes.push('Possibly blank (uniform color)')
      if (blank === undefined) notes.push('Blank check unavailable')
      if (previous) notes.push('Identical to ' + previous.path)
      else seen.set(s.sha256, { blank, path: s.path })
      if (notes.length) {
        s.quality = notes.join(' · ')
        run.warnings.push(s.path + ' · ' + s.quality)
      }
    }
  const issues = findings(m)
  m.license = 'Reference use only. Check the source license before reuse or distribution.'
  m.schemaVersion = 1
  const create = { flag: 'wx', mode: 0o600 }
  fs.writeFileSync('manifest.json', JSON.stringify(m, null, 2), create)
  fs.writeFileSync('unavailable.json', JSON.stringify(issues, null, 2), create)
  fs.writeFileSync('manifest.csv', table(m), create)
  fs.writeFileSync('catalog.html', catalogHTML(m, shots, issues), create)
  verify()
}
function catalogHTML(m, shots, issues) {
  const html =
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' data:; style-src \'unsafe-inline\'; base-uri \'none\'"><title>Visual catalog</title>' +
    '<style>body{max-width:1200px;margin:auto;padding:2rem;font:16px/1.5 system-ui;color:#162936;background:#f8fafb}a{color:#115772}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(216px,1fr));gap:16px}article{background:white;padding:12px;border:1px solid #ccd9de;overflow-wrap:anywhere}img{display:block;width:100%;height:175px;object-fit:contain;background:repeating-conic-gradient(#cbd3dc 0 25%,#f1f4f6 0 50%) 0/20px 20px}img.page{object-fit:cover;object-position:top}small{display:block;color:#526879}h1{overflow-wrap:anywhere}</style>' +
    (m.qualityChecked ? '<style>img:not(.page){object-fit:scale-down}</style>' : '') +
    (m.qualityChecked && m.partial
      ? '<p>Partial capture. Check the findings before using these files.</p>'
      : '') +
    '<h1>' +
    esc(m.runs[0].title || m.url) +
    '</h1><p>' +
    esc(m.url) +
    '</p><p>' +
    m.assets.length +
    ' unique files · ' +
    shots.length +
    ' screenshots · <a href="unavailable.json">' +
    issues.length +
    ' findings</a> · <a href="manifest.csv">CSV</a> · <a href="manifest.json">JSON</a></p><p>' +
    m.license +
    ' Roles are inferred. Inspect the page captures for context.</p>' +
    '<h2>Page captures</h2><section>' +
    shots
      .map(
        (s) =>
          '<article><a href="' +
          s.path +
          '"><img class="page" loading="lazy" alt="" src="' +
          s.path +
          '">' +
          esc(s.label) +
          '</a><small>' +
          s.path.split('/')[1] +
          ' · ' +
          s.width +
          ' × ' +
          s.height +
          (s.quality ? ' · ' + esc(s.quality) : '') +
          '</small></article>',
      )
      .join('') +
    '</section>' +
    [...new Set(m.assets.map((a) => a.role))]
      .map(
        (role) =>
          '<h2>' +
          esc(role) +
          '</h2><section>' +
          m.assets
            .filter((a) => a.role === role)
            .map(
              (a) =>
                (m.qualityChecked && a.format === 'svg'
                  ? '<article><span data-file="'
                  : '<article><a download href="') +
                a.file +
                '">' +
                (role === 'font' || a.note === 'Hidden symbol definitions'
                  ? ''
                  : '<img loading="lazy" alt="" src="' + (a.preview || a.file) + '">') +
                esc(label(a)) +
                (m.qualityChecked && a.format === 'svg' ? '</span><small>' : '</a><small>') +
                esc(a.format + ' ' + dimensions(a)) +
                ' · ' +
                a.bytes +
                ' B</small><small>' +
                esc(a.note) +
                '</small><small>' +
                a.id +
                ' · ' +
                esc([...new Set(a.sources.map((s) => s.via))].join(', ')) +
                '</small></article>',
            )
            .join('') +
          '</section>',
      )
      .join('') +
    '</html>'
  return html
}
function localFile(file, encoding) {
  let dir = ''
  for (const part of file.split('/')) {
    dir = dir ? dir + '/' + part : part
    if (fs.lstatSync(dir).isSymbolicLink()) throw Error('Unexpected link')
  }
  if (!fs.statSync(file).isFile()) throw Error('Expected file')
  return fs.readFileSync(file, encoding)
}
function verify() {
  const m = JSON.parse(localFile('manifest.json', 'utf8'))
  const shots = m.runs.flatMap((r) => r.shots)
  if (!shots.length && !(m.partial && m.assets.length)) throw Error('No screenshots or verified assets')
  const issues = JSON.parse(localFile('unavailable.json', 'utf8'))
  if (JSON.stringify(issues) !== JSON.stringify(findings(m))) throw Error('Findings disagree')
  if (localFile('manifest.csv', 'utf8') !== table(m)) throw Error('CSV and JSON disagree')
  const files = new Set(),
    seen = new Set()
  for (const item of [...m.assets, ...m.runs.flatMap((r) => r.shots)]) {
    const f = item.file || item.path
    if (item.preview) {
      if (
        !/^previews\/[0-9a-f]{20}\.svg$/.test(item.preview) ||
        hash(localFile(item.preview)) !== item.previewHash
      )
        throw Error('Invalid preview')
      files.add(item.preview)
    }
    if (!/^(assets|screenshots)\/[a-z0-9./-]+$/.test(f) || f.includes('..')) throw Error('Unsafe path')
    const b = localFile(f)
    if (hash(b) !== item.sha256 || (item.file && (b.length !== item.bytes || seen.has(item.sha256))))
      throw Error('Integrity mismatch ' + f)
    seen.add(item.sha256)
    files.add(f)
  }
  const catalog = localFile('catalog.html', 'utf8')
  if (m.schemaVersion === 1 && catalog !== catalogHTML(m, shots, issues)) throw Error('Catalog modified')
  for (const f of files) if (!catalog.includes('"' + f + '"')) throw Error('Catalog omission ' + f)
  console.log(
    'Verified files. Assets:',
    m.assets.length,
    'Screenshots:',
    shots.length,
    'Findings:',
    issues.length,
  )
  const notes = m.assets.filter((a) => a.note).length
  if (notes) console.log(notes, 'assets with quality or dependency notes. See catalog.')
  if (m.partial) console.warn('Partial capture. Review unavailable.json.')
  if (!m.assets.length) {
    console.error('No decodable media found. Inspect screenshots and unavailable.json.')
    process.exitCode = 2
  }
}
if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])
) {
  try {
    process.chdir(process.argv[2] || '.')
    verify()
  } catch {
    console.error('Verification failed. Check report files, paths and hashes.')
    process.exitCode = 1
  }
}
