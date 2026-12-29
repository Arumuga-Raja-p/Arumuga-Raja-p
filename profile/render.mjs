// Draws every card in light and dark into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import * as simpleIcons from 'simple-icons'
import subsetFont from 'subset-font'

const root = new URL('../', import.meta.url)
const cardsDir = new URL('profile/cards/', root)
const require = createRequire(import.meta.url)
const config = JSON.parse(await readFile(new URL('profile/config.json', root), 'utf8'))

// ---------- helpers ----------

const n = (v) => String(Math.round(v * 100) / 100)
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const CHAR = 0.6 // JetBrains Mono glyph width, in em
const textWidth = (s, size) => [...s].length * size * CHAR
const fitSize = (s, size, width) => Math.min(size, width / ([...s].length * CHAR))

// Same seed, same squares: a daily run only changes a card when its data changes.
function random(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function wrap(text, max) {
  const lines = ['']
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1)
    if (last && last.length + 1 + word.length > max) lines.push(word)
    else lines[lines.length - 1] = last ? `${last} ${word}` : word
  }
  return lines
}

const fontFiles = {}
for (const w of [500, 700]) {
  fontFiles[w] = await readFile(require.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`))
}

// ---------- icons ----------

const brandIcons = new Map(Object.values(simpleIcons).filter((i) => i?.slug).map((i) => [i.slug, i.path]))
const LINE_ICONS = {
  linkedin: 'M3 3h18v18H3zM7.5 10.5v6M7.5 7.2v.1M11.5 16.5v-6M11.5 13c0-1.600 1-2.500 2.400-2.500s2.600.9 2.600 2.700v3.300',
  mail: 'M2.500 5h19v14h-19zM3 5.500l9 7.500 9-7.500',
  globe: 'M12 2.500a9.500 9.500 0 1 0 0 19 9.500 9.500 0 0 0 0-19zM2.500 12h19M12 2.500c5 5.500 5 13.500 0 19M12 2.500c-5 5.500-5 13.500 0 19',
  code: 'M8 6l-6 6 6 6M16 6l6 6-6 6M14 4l-4 16',
}
function icon(name, x, y, size, color) {
  const at = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`
  if (brandIcons.has(name)) return `<path ${at} fill="${color}" d="${brandIcons.get(name)}"/>`
  return `<path ${at} fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="${LINE_ICONS[name] ?? LINE_ICONS.code}"/>`
}

// ---------- card: one SVG with its own font, styles and loop ----------

const LOOP = 13 // seconds: build, hold until CLEAR, clear, build again
const CLEAR = 12.2
const STEP = 0.05 // delays snap to this grid, so squares share keyframes
const pct = (t) => `${n((clamp(t, 0, LOOP) / LOOP) * 100)}%`

const MOVES = {
  pop: { from: 'opacity:0;transform:scale(0)', peak: 'opacity:1;transform:scale(1.15)', to: 'opacity:1;transform:none', time: 0.4 },
  drop: { from: 'opacity:0;transform:translateY(-70px)', to: 'opacity:1;transform:none', time: 0.4 },
  flip: { from: 'opacity:0;transform:scaleX(0)', to: 'opacity:1;transform:none', time: 0.5 },
  fade: { from: 'opacity:0', to: 'opacity:1', time: 0.5 },
}

class Card {
  constructor(theme, width, height, title) {
    Object.assign(this, { theme, c: config.colors[theme], width, height, title })
    this.body = []
    this.defs = []
    this.css = []
    this.used = new Map()
    this.chars = { 500: new Set(), 700: new Set() }
  }
  add(...parts) { this.body.push(...parts) }

  /** Class that brings an element in `delay` seconds into the loop. */
  anim(move, delay) {
    const step = Math.max(0, Math.round(delay / STEP))
    const key = `${move}${step}`
    if (!this.used.has(key)) {
      const m = MOVES[move]
      const start = step * STEP
      const out = move === 'drop' ? 'opacity:0;transform:none' : m.from
      const frames = [
        `0%,${pct(start)}{${m.from}}`,
        m.peak ? `${pct(start + m.time * 0.65)}{${m.peak}}` : '',
        `${pct(start + m.time)},${pct(CLEAR)}{${m.to}}`,
        `${pct(CLEAR + 0.4)},100%{${out}}`,
      ]
      this.used.set(key, `@keyframes ${key}{${frames.join('')}}.${key}{animation-name:${key}}`)
    }
    return `a ${key}`
  }

  sq(x, y, size, fill, cls = '', extra = '') {
    return `<rect x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" rx="${n(size * 0.2)}" fill="${fill}"${cls && ` class="${cls}"`}${extra}/>`
  }

  text(x, y, str, { size = 20, weight = 500, fill = this.c.text, anchor = 'start', cls = '' } = {}) {
    for (const ch of String(str)) this.chars[weight].add(ch)
    return `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}" font-weight="${weight}" fill="${fill}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}${cls && ` class="${cls}"`} xml:space="preserve">${esc(str)}</text>`
  }

  sampleLabel(x = this.width - 28, y = 34) {
    this.add(this.text(x, y, 'Sample data', { size: 15, fill: this.c.muted, anchor: 'end' }))
  }

  async toString() {
    const faces = []
    for (const w of [500, 700]) {
      if (!this.chars[w].size) continue
      const font = await subsetFont(fontFiles[w], [...this.chars[w]].sort().join(''), { targetFormat: 'woff2' })
      faces.push(`@font-face{font-family:"JetBrains Mono";font-weight:${w};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`)
    }
    const { width: w, height: h, c } = this
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(this.title)}">
<title>${esc(this.title)}</title>
<style>${faces.join('')}text{font-family:"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace}
.a{transform-box:fill-box;transform-origin:center}
@media (prefers-reduced-motion:no-preference){.a{animation:${LOOP}s ease-out infinite both}
${[...this.used.values()].join('\n')}
${this.css.join('\n')}}</style>
${this.defs.length ? `<defs>${this.defs.join('')}</defs>\n` : ''}<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${c.card}" stroke="${c.border}" stroke-width="2"/>
${this.body.join('\n')}
</svg>
`
  }
}

// ---------- data ----------

function sampleData() {
  const rnd = random('sample')
  const start = Date.UTC(2025, 0, 5)
  let total = 0
  const weeks = Array.from({ length: 53 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const level = rnd() < 0.45 ? 0 : 1 + Math.floor(rnd() * 4)
      total += level * 2
      return { date: new Date(start + (w * 7 + d) * 864e5).toISOString().slice(0, 10), weekday: d, count: level * 2, level }
    }),
  )
  return {
    sample: true,
    stats: { commits: 420, prs: 36, issues: 12, stars: 25, repos: 14 },
    languages: { TypeScript: 58, JavaScript: 22, CSS: 12, HTML: 8 },
    calendar: { total, weeks },
  }
}

let data
try {
  data = JSON.parse(await readFile(new URL('profile/data/github.json', root), 'utf8'))
} catch (err) {
  if (err.code !== 'ENOENT') throw err
  console.log('No profile/data/github.json, using sample data. Those cards are labelled "Sample data".')
  data = sampleData()
}

function streaks(days) {
  let run = []
  let longest = []
  for (const day of days) {
    run = day.count > 0 ? [...run, day] : []
    if (run.length > longest.length) longest = run
  }
  // Today may still be empty, and that does not end the streak.
  let end = days.length - 1
  if (end >= 0 && days[end].count === 0) end--
  let first = end
  while (first >= 0 && days[first].count > 0) first--
  return { longest, current: days.slice(first + 1, end + 1) }
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const day = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8)}`
const range = (days) => (!days.length ? 'no active days' : days.length === 1 ? day(days[0].date) : `${day(days[0].date)} - ${day(days.at(-1).date)}`)

/** Whole percentages that add up to exactly 100. */
function percentages(sizes) {
  const sum = sizes.reduce((a, b) => a + b, 0)
  const raw = sizes.map((s) => (s / sum) * 100)
  const out = raw.map(Math.floor)
  const order = raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (let i = 0, left = 100 - out.reduce((a, b) => a + b, 0); i < left; i++) out[order[i][1]]++
  return out
}

// ---------- photo: 40x40 cells, 0-6 from dark to light, -1 for background ----------

const GRID = 40
async function readFace() {
  const input = sharp(fileURLToPath(new URL(config.photo, root)))
  const { data: px, info } = await input.ensureAlpha().resize(GRID * 4, GRID * 4, { fit: 'cover' }).raw().toBuffer({ resolveWithObject: true })
  const cells = Array.from({ length: GRID * GRID }, (_, i) => {
    let r = 0, g = 0, b = 0, solid = 0
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const p = ((Math.floor(i / GRID) * 4 + y) * info.width + (i % GRID) * 4 + x) * 4
      if (px[p + 3] < 200) continue
      r += px[p]; g += px[p + 1]; b += px[p + 2]; solid++
    }
    return solid < 8 ? null : [r / solid, g / solid, b / solid]
  })
  // No transparency: treat everything connected to the top corners in a similar colour as background.
  if (cells.every(Boolean)) {
    const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 28
    const queue = [0, GRID - 1]
    const seen = new Set(queue)
    while (queue.length) {
      const i = queue.pop()
      const x = i % GRID
      for (const j of [x > 0 && i - 1, x < GRID - 1 && i + 1, i - GRID, i + GRID]) {
        if (j === false || j < 0 || j >= cells.length || seen.has(j) || !near(cells[i], cells[j])) continue
        seen.add(j); queue.push(j)
      }
    }
    for (const i of seen) cells[i] = null
  }
  const luma = cells.map((c) => (c ? 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] : null))
  const sorted = luma.filter((v) => v !== null).sort((a, b) => a - b)
  const lo = sorted[Math.floor(sorted.length * 0.03)]
  const hi = sorted[Math.floor(sorted.length * 0.95)]
  return luma.map((v) => (v === null ? -1 : Math.min(6, Math.floor(clamp((v - lo) / (hi - lo || 1), 0, 1) ** 0.85 * 7))))
}
const face = await readFace()

// ---------- 5x7 pixel font ----------

const PIXELS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01111 10000 10000 10000 10000 10000 01111', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01111 10000 10000 10011 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111', 3: '11110 00001 00001 01110 00001 00001 11110',
  4: '10010 10010 10010 11111 00010 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110',
  '-': '00000 00000 00000 11111 00000 00000 00000', ' ': '00000 00000 00000 00000 00000 00000 00000',
}

// ---------- the cards ----------

function header(theme) {
  const card = new Card(theme, 1280, 420, `${config.fullName}. ${config.role}. ${config.location}.`)
  const { c } = card
  const L = c.levels

  const pitch = 8.6
  const ox = 38
  const oy = 38
  face.forEach((shade, i) => {
    const x = i % GRID
    const y = Math.floor(i / GRID)
    // Ripples out from the middle of the face.
    const delay = shade < 0 ? 0 : 0.2 + Math.hypot(x - 20, y - 20) * 0.065
    card.add(card.sq(ox + x * pitch, oy + y * pitch, 7.2, shade < 0 ? L[0] : c.face[shade], card.anim('pop', delay)))
  })

  const letters = [...config.name.toUpperCase()].slice(0, 8)
  const left = 432
  const width = 1242 - left
  const cols = letters.length * 6 + 3
  const p = Math.min(width / cols, 22)
  const size = p * 0.82
  const totalCols = Math.floor((width + p - size) / p)
  const indent = Math.floor((totalCols - (letters.length * 6 - 1)) / 2) // centres the name
  const lit = new Set()
  letters.forEach((ch, i) => {
    const rows = (PIXELS[ch] ?? PIXELS[' ']).split(' ')
    rows.forEach((row, y) => [...row].forEach((bit, x) => bit === '1' && lit.add(`${i * 6 + x + indent},${y + 2}`)))
  })
  const top = 44
  const rnd = random(config.username)
  const shape = []
  for (let x = 0; x < totalCols; x++) for (let y = 0; y < 11; y++) {
    const px = left + x * p
    const py = top + y * p
    const wave = (x + y) * 0.02
    card.add(card.sq(px, py, size, L[0], card.anim('pop', wave)))
    // The random graph, only there while the card builds.
    const level = rnd() < 0.4 ? 0 : 1 + Math.floor(rnd() * 3)
    if (level) card.add(card.sq(px, py, size, L[level], `r r${x % 6}`, ' opacity="0"'))
    if (lit.has(`${x},${y}`)) {
      const bright = theme === 'light' ? (rnd() < 0.3 ? L[4] : L[3]) : rnd() < 0.3 ? L[3] : L[4]
      card.add(card.sq(px, py, size, bright, card.anim('pop', 1.7 + x * 0.035)))
      shape.push(`M${n(px)} ${n(py)}h${n(size)}v${n(size)}h-${n(size)}z`)
    }
  }
  card.css.push(`.r{animation:r ${LOOP}s linear infinite both}@keyframes r{0%,${pct(0.5)}{opacity:0}${pct(0.9)},${pct(2)}{opacity:1}${pct(3)},100%{opacity:0}}`)
  for (let i = 0; i < 6; i++) card.css.push(`.r${i}{animation-delay:${n(i * 0.09)}s}`)

  // Soft light, seen only on the squares of the name.
  card.defs.push(
    `<clipPath id="n"><path d="${shape.join('')}"/></clipPath>`,
    `<linearGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
  )
  card.add(`<g clip-path="url(#n)"><rect class="s" x="${left - 220}" y="${top}" width="200" height="${n(p * 11)}" fill="url(#g)"/></g>`)
  card.css.push(`.s{animation:s ${LOOP}s linear infinite both}@keyframes s{0%,${pct(4)}{transform:translateX(0)}${pct(6)},${pct(8)}{transform:translateX(1060px)}${pct(8.01)}{transform:translateX(0)}${pct(10)},100%{transform:translateX(1060px)}}`)

  const y = top + p * 11 + 58
  card.add(
    card.text(left, y, config.role, { size: fitSize(config.role, 26, width), weight: 700, cls: card.anim('fade', 2.6) }),
    `<g class="${card.anim('fade', 2.9)}">${card.sq(left, y + 27, 14, L[3])}${card.text(left + 26, y + 41, config.location, { size: 21, fill: c.muted })}</g>`,
  )
  return card
}

function about(theme) {
  const rows = config.about
  const gap = 62
  const card = new Card(theme, 1280, 116 + rows.length * gap, `About: ${rows.map((r) => `${r.message} (${r.date})`).join('; ')}`)
  const { c } = card
  card.add(card.text(40, 54, '$ git log --graph', { size: 21, fill: c.muted }))
  rows.forEach((row, i) => {
    const y = 112 + i * gap
    const t = 0.3 + i * 0.6
    const hash = createHash('sha1').update(row.message + row.date).digest('hex').slice(0, 7)
    card.add(card.sq(40, y - 11, 22, i === 0 ? c.levels[3] : c.levels[2], card.anim('pop', t)))
    if (i < rows.length - 1) {
      for (let k = 0; k < 4; k++) card.add(card.sq(47, y + 17 + k * 9.6, 7, c.levels[1], card.anim('pop', t + 0.15 + k * 0.1)))
    }
    let x = 88
    const parts = [card.text(x, y + 7, hash, { size: 21, fill: theme === 'light' ? c.levels[4] : c.levels[4] })]
    x += textWidth(hash, 21) + 20
    if (i === 0) {
      parts.push(card.text(x, y + 7, '(HEAD -> main)', { size: 21, weight: 700, fill: theme === 'light' ? c.levels[3] : c.levels[4] }))
      x += textWidth('(HEAD -> main)', 21) + 20
    }
    const room = 1240 - textWidth(row.date, 19) - 24 - x
    parts.push(
      card.text(x, y + 7, row.message, { size: fitSize(row.message, 22, room), weight: i === 0 ? 700 : 500 }),
      card.text(1240, y + 7, row.date, { size: 19, fill: c.muted, anchor: 'end' }),
    )
    card.add(`<g class="${card.anim('fade', t + 0.1)}">${parts.join('')}</g>`)
  })
  return card
}

function stack(theme) {
  const tools = config.stack.slice(0, 16)
  const gap = 14
  const tile = (1200 - gap * 7) / 8
  const rows = Math.ceil(tools.length / 8)
  const card = new Card(theme, 1280, 80 + rows * tile + (rows - 1) * gap, `Stack: ${tools.map((t) => t.name).join(', ')}`)
  const { c } = card
  tools.forEach((tool, i) => {
    const x = 40 + (i % 8) * (tile + gap)
    const y = 40 + Math.floor(i / 8) * (tile + gap)
    card.add(
      `<g class="${card.anim('flip', 0.1 + i * 0.13)}"><rect x="${n(x)}" y="${n(y)}" width="${n(tile)}" height="${n(tile)}" rx="14" fill="${c.levels[0]}"/>${icon(tool.icon, x + tile / 2 - 24, y + 28, 48, c.text)}${card.text(x + tile / 2, y + tile - 23, tool.name, { size: fitSize(tool.name, 18, tile - 14), anchor: 'middle' })}</g>`,
    )
  })
  return card
}

const HALF_H = 400

function stats(theme) {
  const s = data.stats
  const items = [['commits', s.commits], ['PRs', s.prs], ['issues', s.issues], ['stars', s.stars], ['repos', s.repos]]
  const card = new Card(theme, 630, HALF_H, `Public GitHub stats: ${items.map(([k, v]) => `${v} ${k}`).join(', ')}${data.sample ? ' (sample data)' : ''}`)
  const { c } = card
  card.add(card.text(32, 48, 'Public activity', { size: 21, weight: 700 }))
  if (data.sample) card.sampleLabel()
  const base = 338
  const blocks = items.map(([, v]) => (v > 0 ? 1 + Math.round(Math.log2(v)) : 0))
  const p = Math.min(25, 220 / Math.max(...blocks, 1))
  const size = p * 0.84
  items.forEach(([label, value], i) => {
    const cx = 32 + 566 * ((i + 0.5) / 5)
    const x0 = cx - (p * 3 + size) / 2
    const h = blocks[i]
    for (let k = 0; k < Math.max(h, 1); k++) for (let q = 0; q < 4; q++) {
      const fill = h ? c.levels[1 + Math.min(3, Math.floor((k / h) * 4))] : c.levels[0]
      card.add(card.sq(x0 + q * p, base - (k + 1) * p, size, fill, card.anim('drop', 0.15 + i * 0.2 + k * 0.13 + q * 0.03)))
    }
    const t = 0.35 + i * 0.2 + h * 0.13
    card.add(
      card.text(cx, base - Math.max(h, 1) * p - 14, value.toLocaleString('en-US'), { size: 26, weight: 700, anchor: 'middle', cls: card.anim('fade', t) }),
      card.text(cx, base + 32, label, { size: 18, fill: c.muted, anchor: 'middle' }),
    )
  })
  return card
}

function languages(theme) {
  const all = Object.entries(data.languages).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const list = all.length > 5 ? [...all.slice(0, 4), ['Other', all.slice(4).reduce((t, [, v]) => t + v, 0)]] : all
  const share = list.length ? percentages(list.map(([, v]) => v)) : []
  const label = (i) => (share[i] === 0 ? '<1%' : `${share[i]}%`)
  const card = new Card(theme, 630, HALF_H, `Languages: ${list.map(([k], i) => `${k} ${label(i)}`).join(', ') || 'none yet'}${data.sample ? ' (sample data)' : ''}`)
  const { c } = card
  const L = c.levels
  const colors = theme === 'light' ? [L[3], L[4], L[2], L[1], c.muted] : [L[3], L[4], L[2], c.muted, L[1]]
  card.add(card.text(32, 48, 'Languages', { size: 21, weight: 700 }))
  if (data.sample) card.sampleLabel()
  const cells = share.flatMap((count, i) => Array(count).fill(colors[i]))
  for (let i = 0; i < 100; i++) {
    const x = 32 + (i % 10) * 29
    const y = 78 + Math.floor(i / 10) * 29
    card.add(card.sq(x, y, 24.5, L[0]))
    if (cells[i]) card.add(card.sq(x, y, 24.5, cells[i], card.anim('pop', 0.2 + i * 0.024)))
  }
  list.forEach(([name], i) => {
    const y = 100 + i * 54
    card.add(
      `<g class="${card.anim('fade', 0.4 + i * 0.4)}">${card.sq(352, y - 14, 17, colors[i])}${card.text(382, y, name, { size: fitSize(name, 19, 150) })}${card.text(598, y, label(i), { size: 19, weight: 700, anchor: 'end' })}</g>`,
    )
  })
  return card
}

function streak(theme) {
  const { weeks, total } = data.calendar
  const days = weeks.flat()
  const { longest, current } = streaks(days)
  const plural = (v) => `${v} day${v === 1 ? '' : 's'}`
  const card = new Card(
    theme, 1280, 300,
    `${total} contributions in the last year. Current streak ${plural(current.length)}. Longest streak ${plural(longest.length)}, ${range(longest)}.${data.sample ? ' (sample data)' : ''}`,
  )
  const { c } = card
  const L = c.levels
  const p = 868 / weeks.length
  const size = p * 0.82
  const top = 104
  card.add(card.text(40, 54, 'The last year, one square a day', { size: 21, weight: 700 }))
  if (data.sample) card.sampleLabel(908, 52)
  const order = new Map(longest.map((d, i) => [d.date, i]))
  const pace = Math.min(0.14, 2.2 / Math.max(longest.length, 1))
  let lastLabel = -4
  weeks.forEach((week, w) => {
    const x = 40 + w * p
    const month = week[0]?.date.slice(5, 7)
    const changed = w > 0 && month !== weeks[w - 1][0].date.slice(5, 7)
    if (changed && w - lastLabel >= 3 && w < weeks.length - 2) {
      card.add(card.text(x, top - 12, MONTHS[+month - 1], { size: 15, fill: c.muted }))
      lastLabel = w
    }
    for (const d of week) {
      const y = top + d.weekday * p
      card.add(card.sq(x, y, size, L[d.level], card.anim('pop', w * 0.025 + d.weekday * 0.03)))
      if (order.has(d.date)) {
        card.add(card.sq(x + 1, y + 1, size - 2, L[d.level], card.anim('pop', 2 + order.get(d.date) * pace), ` stroke="${c.text}" stroke-width="2.4"`))
      }
    }
  })
  card.add(`<g class="${card.anim('fade', 2)}">${card.sq(41, 258, 12, 'none', '', ` stroke="${c.text}" stroke-width="2.4"`)}${card.text(64, 270, 'Longest streak', { size: 16, fill: c.muted })}</g>`)
  const facts = [
    [total.toLocaleString('en-US'), 'contributions', `${day(days[0].date)} ${days[0].date.slice(0, 4)} - ${day(days.at(-1).date)} ${days.at(-1).date.slice(0, 4)}`],
    [plural(current.length), 'current streak', current.length ? range(current) : 'starts with the next commit'],
    [plural(longest.length), 'longest streak', range(longest)],
  ]
  facts.forEach(([value, label, dates], i) => {
    const y = 66 + i * 82
    card.add(
      `<g class="${card.anim('fade', 0.6 + i * 0.7)}">${card.text(952, y, value, { size: 30, weight: 700 })}${card.text(952 + textWidth(value, 30) + 14, y, label, { size: 17, fill: c.muted })}${card.text(952, y + 27, dates, { size: 16, fill: c.muted })}</g>`,
    )
  })
  return card
}

function projectsHeading(theme) {
  const card = new Card(theme, 1280, 92, 'Projects')
  const { c } = card
  card.add(card.text(40, 56, 'Projects', { size: 28, weight: 700 }))
  const rnd = random('projects')
  for (let x = 0; x < 56; x++) for (let y = 0; y < 3; y++) {
    const level = rnd() < 1 - x / 62 ? 0 : 1 + Math.floor(rnd() * 4)
    card.add(card.sq(236 + x * 18, 20 + y * 18, 15, c.levels[level], card.anim('pop', x * 0.03 + y * 0.05)))
  }
  return card
}

function project(theme, item) {
  const card = new Card(theme, 630, 232, `${item.name}: ${item.description} ${item.language}. ${item.tags.join(', ')}.`)
  const { c } = card
  card.add(
    card.sq(32, 33, 20, c.levels[3], card.anim('pop', 0.1)),
    card.text(66, 51, item.name, { size: fitSize(item.name, 25, 530), weight: 700, cls: card.anim('fade', 0.2) }),
  )
  wrap(item.description, 49).slice(0, 3).forEach((line, i) => {
    card.add(card.text(32, 92 + i * 28, line, { size: 19, fill: c.muted, cls: card.anim('fade', 0.5 + i * 0.2) }))
  })
  card.add(`<g class="${card.anim('fade', 1)}">${card.sq(32, 184, 15, c.levels[3])}${card.text(56, 198, item.language, { size: 18 })}</g>`)
  let x = 598
  ;[...item.tags].reverse().forEach((tag, i) => {
    const w = textWidth(tag, 16) + 22
    x -= w
    card.add(`<g class="${card.anim('pop', 1.2 + (item.tags.length - i) * 0.15)}"><rect x="${n(x)}" y="176" width="${n(w)}" height="32" rx="7" fill="${c.levels[0]}"/>${card.text(x + w / 2, 197.5, tag, { size: 16, anchor: 'middle' })}</g>`)
    x -= 8
  })
  return card
}

function link(theme, item) {
  const card = new Card(theme, 300, 88, item.name)
  const { c } = card
  const w = 30 + 14 + textWidth(item.name, 22)
  const x = (300 - w) / 2
  card.add(
    `<g class="${card.anim('flip', 0.2)}">${icon(item.icon, x, 29, 30, theme === 'light' ? c.levels[3] : c.levels[4])}</g>`,
    card.text(x + 44, 52, item.name, { size: 22, weight: 700, cls: card.anim('fade', 0.5) }),
  )
  return card
}

function footer(theme) {
  const card = new Card(theme, 1280, 186, 'git push origin main. Everything up-to-date.')
  const { c } = card
  card.add(card.text(40, 56, '$ git push origin main', { size: 22, cls: card.anim('fade', 0.1) }))
  for (let i = 0; i < 60; i++) {
    const x = 40 + i * 20.1
    card.add(card.sq(x, 82, 16.500, c.levels[0]))
    card.add(card.sq(x, 82, 16.500, c.levels[1 + Math.min(3, Math.floor(i / 15))], card.anim('pop', 0.5 + i * 0.035)))
  }
  card.add(card.text(40, 146, 'Everything up-to-date', { size: 22, weight: 700, cls: card.anim('fade', 2.8) }))
  return card
}

// ---------- write everything ----------

const cards = [
  ['header', header], ['about', about], ['stack', stack], ['stats', stats], ['languages', languages], ['streak', streak],
  ['projects', projectsHeading],
  ...config.projects.map((p, i) => [`project-${i + 1}-${slug(p.name)}`, (t) => project(t, p)]),
  ...config.links.map((l) => [`link-${slug(l.name)}`, (t) => link(t, l)]),
  ['footer', footer],
]

await mkdir(cardsDir, { recursive: true })
const written = new Set()
const alt = {}
for (const [name, draw] of cards) {
  for (const theme of ['light', 'dark']) {
    const card = draw(theme)
    alt[name] = card.title
    written.add(`${name}-${theme}.svg`)
    await writeFile(new URL(`${name}-${theme}.svg`, cardsDir), await card.toString())
  }
}
// Drop cards left over from a renamed or removed project or link.
for (const file of await readdir(cardsDir)) {
  if (file.endsWith('.svg') && !written.has(file)) await rm(new URL(file, cardsDir))
}

const picture = (name, width, href) => {
  const img = `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><source media="(prefers-color-scheme: light)" srcset="profile/cards/${name}-light.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt[name])}"></picture>`
  return href ? `<a href="${esc(href)}">${img}</a>` : img
}
const names = cards.map(([name]) => name)
const projectNames = names.filter((x) => x.startsWith('project-'))
const linkNames = names.filter((x) => x.startsWith('link-'))
const block = (...pictures) => `<p align="center">\n${pictures.map((p) => `  ${p}`).join('\n')}\n</p>`
const projectRows = []
for (let i = 0; i < projectNames.length; i += 2) {
  projectRows.push(block(...projectNames.slice(i, i + 2).map((name, k) => picture(name, '49%', config.projects[i + k].url))))
}
await writeFile(new URL('README.md', root), [
  '<!-- Made by profile/render.mjs. Edit profile/config.json, not this file. -->',
  block(picture('header', '100%')),
  block(picture('about', '100%')),
  block(picture('stack', '100%')),
  block(picture('stats', '49%'), picture('languages', '49%')),
  block(picture('streak', '100%')),
  block(picture('projects', '100%')),
  ...projectRows,
  block(...linkNames.map((name, i) => picture(name, '23%', config.links[i].url))),
  block(picture('footer', '100%')),
].join('\n\n') + '\n')
console.log(`Wrote ${written.size} cards and README.md`)
