// scan.js (v4): a scanned book. The app (app/Scan.swift) gives every page as the Mac's OCR saw it (Apple Vision, or the
// PDF's own text layer when the page has one): { w, h, lines: [{ t, x, y, w, h, words: [{ t, x, y, w, h }] }] } in the
// picture's pixels, top-left origin. Here: the reading order (columns, two-page spreads), running headers, footers and page
// numbers dropped when they repeat, hyphenated line ends joined for the voice, paragraphs. Then a foliate book object with
// one section per page, in one of two views:
//   page = the scanned picture itself, every word a transparent SVG <text> fitted to its box (select and copy work), and two
//          layers under the words where speech.js draws the sentence band and the spoken word;
//   text = the recognised words as paragraphs, with the normal highlight and font size.
// Both views put the SAME text nodes in the same order, so speech.js cuts the same sentences in either.

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const median = a => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1] }

// ---------- running headers, footers, page numbers ----------
const PAGE_NO = /^[\s\-–—.|•·()[\]]*([0-9]{1,4}|[ivxlcdm]{1,7})[\s\-–—.|•·()[\]]*$/i
const norm = t => t.toLowerCase().replace(/[^\p{L}]+/gu, '')
const topBand = (p, l) => l.y + l.h / 2 < p.h * 0.12
const bottomBand = (p, l) => l.y + l.h / 2 > p.h * 0.9

// the text at the top and the bottom of a page (to compare with its neighbours)
function edges(p) {
  const out = new Set()
  for (const l of p?.lines ?? []) if (topBand(p, l) || bottomBand(p, l)) { const n = norm(l.t); if (n.length >= 4) out.add(n) }
  return out
}

export function dropEdges(page, neighbours = []) {
  const seen = new Set()
  for (const n of neighbours) for (const e of edges(n)) seen.add(e)
  const kept = [], dropped = []
  for (const l of page.lines) {
    const edge = topBand(page, l) || bottomBand(page, l)
    if (edge && (PAGE_NO.test(l.t) || seen.has(norm(l.t)))) dropped.push(l); else kept.push(l)
  }
  return { kept, dropped }
}

// ---------- reading order ----------
const byY = (a, b) => {
  const dy = (a.y + a.h / 2) - (b.y + b.h / 2)
  return Math.abs(dy) < Math.min(a.h, b.h) * 0.5 ? a.x - b.x : dy
}

// the widest empty vertical gap near the middle of [x0, x1] that has text on both sides: the gutter between columns
function findGap(lines, x0, x1) {
  const span = x1 - x0
  if (span <= 0) return null
  const narrow = lines.filter(l => l.w < span * 0.62)
  if (narrow.length < 6 || narrow.length < lines.length * 0.6) return null
  const N = 240, bins = new Uint16Array(N)
  for (const l of narrow) {
    const a = Math.max(0, Math.floor((l.x - x0) / span * N)), b = Math.min(N - 1, Math.floor((l.x + l.w - x0) / span * N))
    for (let k = a; k <= b; k++) bins[k]++
  }
  let best = null
  for (let k = Math.floor(N * 0.25); k < Math.ceil(N * 0.75); k++) {
    if (bins[k]) continue
    let e = k; while (e + 1 < N && !bins[e + 1]) e++
    let s = k; while (s - 1 >= 0 && !bins[s - 1]) s--
    if (!best || e - s > best.e - best.s) best = { s, e }
    k = e
  }
  if (!best || (best.e - best.s + 1) < N * 0.008) return null
  const gap = x0 + (best.s + best.e + 1) / 2 / N * span
  const left = narrow.filter(l => l.x + l.w <= gap).length, right = narrow.filter(l => l.x >= gap).length
  return left >= 3 && right >= 3 ? gap : null
}

export function order(lines, x0, x1, depth = 0) {
  const sorted = [...lines].sort(byY)
  const gap = depth < 3 ? findGap(lines, x0, x1) : null
  if (gap == null) return sorted
  // a line across the gutter (a title over both columns) cuts the page into bands, read top to bottom
  const out = []
  let band = []
  const flush = () => {
    const L = band.filter(l => l.x + l.w / 2 < gap), R = band.filter(l => l.x + l.w / 2 >= gap)
    out.push(...order(L, x0, gap, depth + 1), ...order(R, gap, x1, depth + 1))
    band = []
  }
  for (const l of sorted) {
    if (l.x < gap - 4 && l.x + l.w > gap + 4) { flush(); out.push(l) } else band.push(l)
  }
  flush()
  return out
}

// ---------- words, separators, paragraphs ----------
// every word: { t (as printed), say (what the voice gets), x, y, w, h, line, sep }; sep follows the word: ' ', '' or '\n'
export function layout(page, neighbours = []) {
  const { kept, dropped } = dropEdges(page, neighbours)
  const lines = order(kept.filter(l => l.words?.length), 0, page.w)
  const mh = median(lines.map(l => l.h)) || 20
  const words = []
  let prev = null
  lines.forEach((l, li) => {
    if (prev) {
      const last = words[words.length - 1]
      const gapY = l.y - (prev.y + prev.h)
      const jumped = l.y + l.h / 2 < prev.y + prev.h / 2 - mh * 0.3 || l.x > prev.x + prev.w   // a new column or band
      const indent = l.x - prev.x > mh * 0.6 && /[.!?:"”’)]$/.test(last.say)
      const shortPrev = prev.w < l.w * 0.75                          // a heading, or the last line of a paragraph
      if (jumped || gapY > mh * 0.8 || indent || shortPrev) last.sep = '\n'
      else if (/[A-Za-z\u00C0-\u024F][-\u00AC\u00AD]$/.test(last.say) && /^\p{Ll}/u.test(l.words[0].t)) {
        last.say = last.say.slice(0, -1); last.sep = ''                                       // dra- / matically
      } else last.sep = ' '
    }
    l.words.forEach((w, k) => words.push({ t: w.t, say: w.t, x: w.x, y: w.y, w: w.w, h: w.h, line: li, sep: k < l.words.length - 1 ? ' ' : '\n' }))
    prev = l
  })
  if (words.length) words[words.length - 1].sep = '\n'
  return { words, dropped, lines: lines.length }
}

// ---------- the two views ----------
const STYLE_PAGE = `
  html, body { margin: 0 !important; padding: 0 !important; }
  svg.scan { display: block; width: 100%; height: auto; margin: 0 auto; }
  svg.scan text { fill: transparent; white-space: pre; font-family: Georgia, serif; cursor: text; }
  svg.scan text::selection { fill: transparent; background: #e9853b66; }
`
const STYLE_TEXT = `
  .pg { text-align: center; opacity: .45; font: 600 .7em ui-monospace, monospace; letter-spacing: .2em; margin: 1.2em 0 .6em; }
  .pg::before { content: attr(data-n); }
  .scanned-empty { opacity: .5; font-style: italic; text-align: center; }
`

export function pageHTML({ page, words, img, lang, n }) {
  const W = page.w, H = page.h
  let svg = `<svg class="scan" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">`
    + `<image href="${esc(img)}" x="0" y="0" width="${W}" height="${H}"/>`
    + `<g id="hl-sent" fill="#ffd93b" fill-opacity=".45"></g><g id="hl-word" fill="#e23b4e" fill-opacity=".55"></g>`
  for (const w of words) {
    const fs = Math.max(4, w.h * 0.78)
    svg += `<text x="${w.x.toFixed(1)}" y="${(w.y + w.h * 0.8).toFixed(1)}" font-size="${fs.toFixed(1)}" textLength="${Math.max(1, w.w).toFixed(1)}"`
      + ` lengthAdjust="spacingAndGlyphs" data-b="${w.x.toFixed(1)},${w.y.toFixed(1)},${w.w.toFixed(1)},${w.h.toFixed(1)}" data-l="${w.line}">`
      + esc(w.say) + '</text>' + w.sep
  }
  svg += '</svg>'
  return `<!DOCTYPE html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${n}</title><style>${STYLE_PAGE}</style></head>`
    + `<body class="scan">${svg}</body></html>`
}

export function textHTML({ words, lang, n }) {
  let body = `<div class="pg" data-n="${n}"></div><p>`
  for (const w of words) body += esc(w.say) + (w.sep === '\n' ? '</p>\n<p>' : w.sep)
  body += '</p>'
  if (!words.length) body += `<p class="scanned-empty"></p>`
  return `<!DOCTYPE html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${n}</title><style>${STYLE_TEXT}</style></head>`
    + `<body>${body.replace(/<p><\/p>\n?/g, '')}</body></html>`
}

// ---------- the book foliate opens ----------
// getPage(i) -> the page as recognised (waits for the OCR); peek(i) -> the page if it is already recognised, else null;
// image(i) -> a URL of the page picture (blob)
export function makeScanBook({ count, title, lang, view, getPage, peek, image }) {
  const urls = new Map()
  const html = async i => {
    const page = await getPage(i)
    if (!page) throw new Error(`page ${i + 1} could not be read`)
    const near = (await Promise.all([i - 2, i - 1, i + 1, i + 2].filter(k => k >= 0 && k < count).map(peek))).filter(Boolean)
    const { words } = layout(page, near)
    return view === 'text' ? textHTML({ words, lang, n: i + 1 })
      : pageHTML({ page, words, img: await image(i), lang, n: i + 1 })
  }
  const sections = Array.from({ length: count }, (_, i) => ({
    id: String(i), linear: 'yes', size: 4000,
    load: async () => {
      const u = URL.createObjectURL(new Blob([await html(i)], { type: 'text/html' }))
      urls.set(i, u)
      return u
    },
    unload: () => { const u = urls.get(i); if (u) { URL.revokeObjectURL(u); urls.delete(i) } },
    createDocument: async () => new DOMParser().parseFromString(await html(i), 'text/html'),
  }))
  return {
    metadata: { title, language: lang },
    rendition: { layout: 'reflowable' },
    dir: 'ltr',
    sections,
    toc: sections.map((s, i) => ({ label: 'Page ' + (i + 1), href: s.id })),
    resolveHref: href => ({ index: Math.max(0, Math.min(count - 1, parseInt(href, 10) || 0)), anchor: () => 0 }),
    splitTOCHref: href => [href, null],
    getTOCFragment: () => null,
    isExternal: () => false,
  }
}

// ---------- the highlight on a scanned page (speech.js calls this instead of CSS highlights) ----------
// sentence: one band per printed line, from the first to the last of its words in the range; word: a block per box
export function scanLight(doc, name, r) {
  const g = doc.getElementById(name === 'mantra-word' ? 'hl-word' : 'hl-sent')
  if (!g) return false
  g.replaceChildren()
  if (!r) return true
  const ns = 'http://www.w3.org/2000/svg'
  const boxes = new Map()
  for (const t of doc.querySelectorAll('svg.scan text')) {
    const node = t.firstChild
    if (!node) continue
    let hit = false
    try { hit = r.intersectsNode(node) && !(r.endContainer === node && r.endOffset === 0) && !(r.startContainer === node && r.startOffset >= node.length) } catch {}
    if (!hit) continue
    const [x, y, w, h] = t.dataset.b.split(',').map(Number)
    const k = name === 'mantra-word' ? boxes.size : t.dataset.l
    const b = boxes.get(k)
    if (!b) boxes.set(k, { x0: x, y0: y, x1: x + w, y1: y + h })
    else { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x + w); b.y1 = Math.max(b.y1, y + h) }
  }
  for (const b of boxes.values()) {
    const pad = (b.y1 - b.y0) * 0.12
    const e = doc.createElementNS(ns, 'rect')
    e.setAttribute('x', (b.x0 - pad).toFixed(1)); e.setAttribute('y', (b.y0 - pad).toFixed(1))
    e.setAttribute('width', (b.x1 - b.x0 + 2 * pad).toFixed(1)); e.setAttribute('height', (b.y1 - b.y0 + 2 * pad).toFixed(1))
    e.setAttribute('rx', (pad).toFixed(1))
    g.append(e)
  }
  return true
}
