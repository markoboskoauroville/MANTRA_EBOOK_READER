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
const bottomBand = (p, l) => l.y + l.h / 2 > p.h * 0.86          // v7: Trail Guide's footer sits at 0.89

// the text at the top and the bottom of a page (to compare with its neighbours)
function edges(p) {
  const out = new Set()
  const ls = p?.lines ?? []
  if (!ls.length) return out
  const mh = median(ls.map(l => l.h)) || 20
  const top = Math.min(...ls.map(l => l.y)), bottom = Math.max(...ls.map(l => l.y + l.h))
  // v7b: only the neighbour's outermost lines count (its figure label "Hamate" made p. 130's title vanish)
  for (const l of ls) if ((topBand(p, l) && l.y - top < mh * 1.5) || (bottomBand(p, l) && bottom - (l.y + l.h) < mh * 1.5)) {
    const n = norm(l.t); if (n.length >= 4) out.add(n)
  }
  return out
}

export function dropEdges(page, neighbours = []) {
  const seen = new Set()
  for (const n of neighbours) for (const e of edges(n)) seen.add(e)
  const kept = [], dropped = []
  // v7b: only the outermost lines can be a running header or footer (the list "Anterior / Middle / Posterior" under a title
  // near the top was dropped because the next pages had the same words as figure labels)
  const ls = page.lines, mh = median(ls.map(l => l.h)) || 20
  const top = Math.min(...ls.map(l => l.y)), bottom = Math.max(...ls.map(l => l.y + l.h))
  const outer = l => l.y - top < mh * 1.5 || bottom - (l.y + l.h) < mh * 1.5
  for (const l of page.lines) {
    // a big title repeated on the facing page ("Bony Landmark Trails") is a title, not a running header
    const folio = bottomBand(page, l) && outer(l) && /^\d{1,4}\s+\S|\S\s+\d{1,4}$/.test(l.t.trim()) && l.t.trim().split(/\s+/).length <= 7
    const edge = (topBand(page, l) || bottomBand(page, l)) && (PAGE_NO.test(l.t) || folio || (outer(l) && l.h < mh * 1.4))
    // a short phrase with the page number at one end ("398 Trail Guide to the Body", "Shoulder & Arm 67") is a footer even
    // when the neighbours cannot confirm it (index pages, whose last lines are long columns)
    if (edge && (PAGE_NO.test(l.t) || seen.has(norm(l.t)) || folio)) dropped.push(l); else kept.push(l)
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

// ---------- v7 (R7, Trail Guide to the Body): pieces, blocks, labels, captions, XY order ----------
// Marko, 19.12.2026: "Trail Guide Book ... is very challenging to be read ... check if it reads in logical order."
// Found on its pages: (1) Vision joins a line of the left column and the line beside it in the right column into ONE line,
// so no gutter was ever seen and the columns were read interleaved; (2) figure labels ("First rib (cut)") were read as text;
// (3) a box under two columns was glued to the columns above it. Now: a line is cut where its words are far apart, the
// pieces are stacked into blocks, small loose blocks without a sentence are labels (seen on the picture, not read),
// "(0.27) ..." / "Figure 2.1 ..." blocks are captions ("Figure 0.27. ..."), and the blocks are read by an XY cut: a wide empty
// band across the page first, then the gutter between columns, top to bottom inside each.
const CAPTION = /^\(?\s*(?:fig(?:ure)?\.?\s*)?(\d{1,2}\.\d{1,3}[a-z]?)\)?\s*/i

// v44 (Marko's poster of 23.12.2026: "it reads from one column to the other and coming back to the first"): columns set so
// close that their lines touch leave no empty strip between them, and Vision joins two neighbours with an ordinary word gap.
// What still shows the column is its LEFT EDGE: many lines start there, and the lines on its left end there. An edge is
// { x, y0, y1 }: where it is, and from which to which height its column runs. Only columns of running text count (20 letters
// a line), not a figure's labels or the cells of a table.
function columnEdges(lines, mh) {
  const ls = lines.filter(l => l.words?.length).sort((a, b) => a.x - b.x), out = []
  if (ls.length < 10) return out
  const mid = l => l.y + l.h / 2, isText = a => median(a.map(l => l.t.length)) >= 20
  for (let i = 0; i < ls.length;) {
    const own = ls.filter((l, k) => k >= i && l.x - ls[i].x <= mh)               // the lines that start here
    const x = ls[i].x, y0 = Math.min(...own.map(mid)), y1 = Math.max(...own.map(mid))
    const left = ls.filter(l => l.x < x - mh * 2 && mid(l) >= y0 && mid(l) <= y1)
    const over = left.filter(l => l.x + l.w > x + mh * 0.5).length, end = left.length - over
    if (own.length >= 5 && end >= 5 && over <= end * 0.25 && isText(own) && isText(left)) { out.push({ x, y0, y1 }); i += own.length } else i++
  }
  return out
}

function pieces(lines, mh, edges = []) {
  const out = []
  const starts = lines.map(l => l.x)
  const at = (e, w) => w.x > e.x - mh * 0.3 && w.x < e.x + mh * 0.6
  const beside = (e, my) => {
    const near = lines.filter(n => n.words?.length && Math.abs(n.y + n.h / 2 - my) < mh * 2)
    return near.some(n => n.x > e.x - mh * 0.3 && n.x <= e.x + mh) && !near.some(n => n.x < e.x - mh * 2 && n.x + n.w > e.x + mh * 0.6 && !n.words.some(w => at(e, w)))
  }
  for (const l of lines) {
    const ws = l.words || []
    if (!ws.length) continue
    // v44: a line that starts where other lines start, and has a word exactly on the edge of a column running beside it, is
    // two lines joined. In a paragraph as wide as the page a word can stand there by chance: then the lines right above or
    // below run over the edge too, with no word on it, and nothing is cut
    const my = l.y + l.h / 2, lined = starts.filter(x => Math.abs(x - l.x) < mh * 0.5).length >= 4
    const cuts = !lined ? [] : edges.filter(e => l.x < e.x - mh * 2 && my >= e.y0 && my <= e.y1 && beside(e, my))
    const onEdge = w => cuts.some(e => at(e, w))
    let cur = [ws[0]]
    const push = () => {
      const x0 = Math.min(...cur.map(w => w.x)), y0 = Math.min(...cur.map(w => w.y))
      const x1 = Math.max(...cur.map(w => w.x + w.w)), y1 = Math.max(...cur.map(w => w.y + w.h))
      out.push({ t: cur.map(w => w.t).join(' '), x: x0, y: y0, w: x1 - x0, h: Math.max(l.h, y1 - y0) || l.h, words: cur })
    }
    for (let k = 1; k < ws.length; k++) {
      const a = ws[k - 1], b = ws[k]
      if (b.x - (a.x + a.w) > Math.max(mh * 1.15, l.h * 1.15) || onEdge(b)) { push(); cur = [b] } else cur.push(b)
    }
    push()
  }
  return out
}

// how wide a letter of a line is: a title's letters are wider than the body's, and unlike the OCR box height (drawn 40 px
// tall on an ordinary line on pp. 106 and 213) this does not wobble
const cw = l => l.w / Math.max(1, l.t.replace(/\s+/g, ' ').length)

function blocks(ps, mh) {
  const body = median(ps.filter(l => l.t.length >= 20).map(cw)) || median(ps.map(cw)) || 10
  const sorted = [...ps].sort((a, b) => a.y - b.y || a.x - b.x)
  const bs = []
  for (const p of sorted) {
    let best = null
    for (const b of bs) {
      const last = b.lines[b.lines.length - 1]
      const gap = p.y - (last.y + last.h)
      // overlapping boxes still follow on when the piece's middle is below the last line's middle (OCR boxes overlap)
      if (gap > mh * 0.95 || (gap < -mh * 0.6 && p.y + p.h / 2 <= last.y + last.h / 2 + mh * 0.3)) continue
      const ov = Math.min(p.x + p.w, last.x + last.w) - Math.max(p.x, last.x)
      if (ov < Math.min(p.w, last.w) * 0.3 && Math.abs(p.x - last.x) > mh * 1.5) continue
      // a title never joins the text under it; a title is short (an OCR box drawn too tall on a long line is not one)
      const big = l => cw(l) > body * 1.3 && l.h > mh * 1.15 && l.words.length <= 8 && !/[.,;]$/.test(l.t.trim())
      if (big(p) !== big(last)) continue
      if (!best || gap < best.gap) best = { b, gap }
    }
    if (best) best.b.lines.push(p); else bs.push({ lines: [p] })
  }
  for (const b of bs) {
    b.x = Math.min(...b.lines.map(l => l.x)); b.y = Math.min(...b.lines.map(l => l.y))
    b.x1 = Math.max(...b.lines.map(l => l.x + l.w)); b.y1 = Math.max(...b.lines.map(l => l.y + l.h))
    b.words = b.lines.reduce((n, l) => n + l.words.length, 0)
  }
  // v7b: a heading is big AND has something starting right under it at its left edge, unless it is very big (a chapter title);
  // a slanted bold label in a drawing ("Pronator teres") has a tall box too, but nothing aligned under it
  const pageTop = Math.min(...bs.map(b => b.y))
  for (const b of bs) {
    const h = median(b.lines.map(l => l.h)), c = median(b.lines.map(cw))
    b.heading = b.lines.length <= 2 && c > body * 1.25 && h > mh * 1.15 && b.words <= 10
      && (c > body * 2.2 || b.y - pageTop < mh || bs.some(t => t !== b && t.y - b.y1 > -mh * 0.5 && t.y - b.y1 < mh * 2 && Math.abs(t.x - b.x) < mh * 2))
  }
  for (const b of bs) {
    const words = b.words
    const text = b.lines.map(l => l.t).join(' ')
    b.caption = CAPTION.test(b.lines[0].t) && /\d\.\d/.test(b.lines[0].t.slice(0, 12))
    const heading = b.heading
    const ends = /[.!?:;]["”’)]?$/.test(text.trim())
    b.letters = /\p{L}{2}/u.test(text)
    // three or more rows, left edges together, each starting with a capital: a list ("Extension / Triceps brachii / Anconeus")
    const rows = b.lines.length >= 3 && b.lines.every(l => /^[\p{Lu}\d•(]/u.test(l.t.trim()) && Math.abs(l.x - b.lines[0].x) < mh * 0.5)
    b.text = !b.caption && !heading && ((b.lines.length >= 2 && (words >= 12 || ends)) || rows)
    b.label = !b.letters || (!b.caption && !heading && !rows && ((words <= 12 && !ends && words / b.lines.length < 5)
      || (words <= 10 && b.lines.length <= 3 && !ends)
      || (words <= 3 && b.lines.length === 1)))
  }
  // a short block right above or under real text in the same column is part of it (a list row, a subtitle), not a label;
  // a label floats alone beside a picture
  for (const b of bs) {
    if (!b.label || !b.letters) continue
    const w = b.x1 - b.x
    b.label = !bs.some(t => (t.text || t.heading) && t !== b
      && Math.min(b.x1, t.x1) - Math.max(b.x, t.x) >= w * 0.5
      && Math.max(t.y - b.y1, b.y - t.y1) < mh * 1.5)
  }
  // v7b: a list is text: three or more short lines stacked with the same left edge and tight spacing (a contents list, the
  // "Anterior / Middle / Posterior" under a title); and a short block right under a heading, aligned with it
  const cand = bs.filter(b => b.letters && !b.text && !b.caption).sort((a, b) => a.y - b.y)
  const used = new Set()
  for (const b of cand) {
    if (used.has(b)) continue
    const chain = [b]
    for (const c of cand) {
      const last = chain[chain.length - 1]
      if (c === last || used.has(c) || c.y <= last.y) continue
      if (Math.abs(c.x - b.x) < mh && c.y - last.y1 >= -mh * 0.3 && c.y - last.y1 < mh * 1.6) chain.push(c)
    }
    // a contents list: every row has its page number to the right on the same line
    const numbered = chain.every(c => c.lines.some(r => bs.some(n => !n.letters && n.lines.some(l => /\d/.test(l.t) && l.x > r.x + r.w
      && Math.abs(l.y + l.h / 2 - (r.y + r.h / 2)) < mh * 0.6))))
    // or the list starts right under a heading or text, aligned with it
    const under = bs.some(t => (t.heading || t.text) && b.y - t.y1 > -mh * 0.5 && b.y - t.y1 < mh * 2 && Math.abs(b.x - t.x) < mh * 2.5)
    if (chain.length >= 3 && (numbered || under)) chain.forEach(c => { c.label = false; c.list = true; used.add(c) })
  }
  // v7b: a short block on the left edge of a text column, close under (or over) the column's blocks, is in that column:
  // the Action / Origin / Insertion / Nerve rows of every muscle page ("O Posterior iliac crest")
  const inCol = new Set(bs.filter(b => b.text || b.list || (!b.label && !b.caption && b.letters && b.lines.length >= 2)))
  for (let again = true; again;) {
    again = false
    for (const b of bs) {
      if (!b.label || !b.letters || b.caption) continue
      if ([...inCol].some(t => Math.abs(b.x - t.x) < mh * 2 && Math.max(b.y - t.y1, t.y - b.y1) < mh * 2.2)) {
        b.label = false; b.list = true; inCol.add(b); again = true
      }
    }
  }
  for (let again = true; again;) {
    again = false
    for (const b of bs) {
      if (!b.label || !b.letters) continue
      if (bs.some(t => !t.label && (t.heading || t.list) && t !== b && b.y - t.y1 > -mh * 0.5 && b.y - t.y1 < mh * 1.5
        && Math.abs(b.x - t.x) < mh * 1.5)) { b.label = false; b.list = true; again = true }
    }
  }
  return bs
}

function bands(bs, mh) {
  const ys = [...bs].sort((a, b) => a.y - b.y), out = []
  let cur = [], reach = -1e9
  for (const b of ys) {
    if (cur.length && b.y - reach > mh * 2.2) { out.push(cur); cur = [] }
    cur.push(b); reach = Math.max(reach, b.y1)
  }
  if (cur.length) out.push(cur)
  return out
}

function xycut(bs, mh, edges = [], depth = 0) {
  if (bs.length <= 1 || depth > 12) return bs
  const ys = [...bs].sort((a, b) => a.y - b.y)
  // 1. a wide empty band across everything: top part first
  let reach = ys[0].y1
  for (let k = 1; k < ys.length; k++) {
    if (ys[k].y - reach > mh * 2.2) return [...xycut(ys.slice(0, k), mh, edges, depth + 1), ...xycut(ys.slice(k), mh, edges, depth + 1)]
    reach = Math.max(reach, ys[k].y1)
  }
  // 2. a gutter: an x where no block lies, with text on both sides; a block across it (a title) cuts the band
  const xs = [...bs].sort((a, b) => a.x - b.x)
  let right = xs[0].x1
  for (let k = 1; k < xs.length; k++) {
    if (xs[k].x - right > mh * 0.8) return [...xycut(xs.slice(0, k), mh, edges, depth + 1), ...xycut(xs.slice(k), mh, edges, depth + 1)]
    right = Math.max(right, xs[k].x1)
  }
  // 2b. v44: no empty strip, but the left edge of a column, and no block runs over it
  for (const e of edges) {
    const isR = b => b.x > e.x - mh * 0.3, L = bs.filter(b => !isR(b)), R = bs.filter(isR)
    if (L.length && R.length && L.every(b => b.x1 < e.x + mh * 0.5)) return [...xycut(L, mh, edges, depth + 1), ...xycut(R, mh, edges, depth + 1)]
  }
  // 3. a block that spans the others (a title over columns): it and what is above it first, then the rest
  for (let k = 1; k < ys.length; k++) {
    const above = ys.slice(0, k), below = ys.slice(k)
    if (Math.max(...above.map(b => b.y1)) <= Math.min(...below.map(b => b.y)) + mh * 0.3)
      return [...xycut(above, mh, edges, depth + 1), ...xycut(below, mh, edges, depth + 1)]
  }
  return ys
}

// the lines of a page in reading order; each line knows when it ends a block (end) and whether it begins a caption
export function readingOrder(page, kept) {
  const mh = median(kept.map(l => l.h)) || 20
  // a loose letter or two ("b", "a)") beside a list is its marker, never a line of its own (it broke the list on p. 59)
  const edges = columnEdges(kept, mh)
  const bs = blocks(pieces(kept, mh, edges).filter(p => !/^[\p{L}][.)]?$/u.test(p.t.trim())), mh)
  // v44: on a page of columns, the band above all of them, clear of everything below it, is the page's header: what stands on
  // the row of its title is a title too ("DUO - 2 configurations in 1" and "Solo" beside "Sound Life"), not a figure's label (a
  // drawing at the top has labels on other rows too: then none of them is a title)
  const head = edges.length ? bands(bs, mh)[0] : [], loose = head.filter(b => b.label && b.letters)
  const titled = b => head.some(h => h.heading && Math.min(b.y1, h.y1) - Math.max(b.y, h.y) > (b.y1 - b.y) * 0.3)
  if (loose.every(titled) && head.every(b => edges.every(e => b.y1 < e.y0))) for (const b of loose) b.label = false
  // the page in wide bands first; in each band the text, and its captions after it (body text flows first)
  const read = []
  for (const band of bands(bs.filter(b => !b.label), mh)) {
    const o = xycut(band, mh, edges)
    read.push(...o.filter(b => !b.caption), ...o.filter(b => b.caption))
  }
  const out = []
  for (const b of read) {
    b.lines.sort((a, c) => a.y - c.y || a.x - c.x)
    b.lines.forEach((l, k) => out.push(Object.assign(l, { end: k === b.lines.length - 1, caption: b.caption && k === 0 })))
  }
  return { lines: out, labels: bs.filter(b => b.label), blocks: read }
}

// ---------- words, separators, paragraphs ----------
// every word: { t (as printed), say (what the voice gets), x, y, w, h, line, sep }; sep follows the word: ' ', '' or '\n'
export function layout(page, neighbours = []) {
  const { kept, dropped } = dropEdges(page, neighbours)
  const { lines, labels } = readingOrder(page, kept.filter(l => l.words?.length))   // v7: blocks, labels out, XY order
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
      const lower = /^\p{Ll}/u.test(l.words[0].t)
      // v30 (R5): a sentence running from the foot of one column (the left page of a spread) to the top of the next
      // is one sentence: no sentence end before the jump and a lower-case start after it
      const carried = jumped && lower && !l.caption && !/[.!?:]["”’)\]]*$/.test(last.say)
      if (!carried && (prev.end || jumped || gapY > mh * 0.8 || indent || shortPrev)) last.sep = '\n'
      else if (/[A-Za-z\u00C0-\u024F][-\u00AC\u00AD]$/.test(last.say) && lower) {
        last.say = last.say.slice(0, -1); last.sep = ''                                       // dra- / matically
      } else last.sep = ' '
    }
    l.words.forEach((w, k) => words.push({ t: w.t, say: w.t, x: w.x, y: w.y, w: w.w, h: w.h, line: li, sep: k < l.words.length - 1 ? ' ' : '\n' }))
    if (l.caption) {                                  // v7: "(0.27) Anterior view" is said "Figure 0.27. Anterior view"
      const f = words[words.length - l.words.length], m = CAPTION.exec(l.t)
      if (f && m && f.t.includes(m[1])) { f.p = f.t; f.say = 'Figure ' + m[1] + '.' }
    }
    prev = l
  })
  if (words.length) words[words.length - 1].sep = '\n'
  return { words, dropped, labels, lines: lines.length }
}

// v53 (ER5a): every printed line for the small PDF, nothing left out: header, the text in reading order, labels, footer, what remains
export function exportLines(page, neighbours = []) {
  for (const l of page.lines) for (const w of l.words ?? []) w.c = l.c ?? 1
  const { kept, dropped } = dropEdges(page, neighbours)
  const { lines, labels } = readingOrder(page, kept.filter(l => l.words?.length))
  const top = l => l.y < page.h / 2, used = new Set(), out = []
  const add = ws => {
    ws = ws.filter(w => !used.has(w)); if (!ws.length) return
    ws.forEach(w => used.add(w))
    const x = Math.min(...ws.map(w => w.x)), y = Math.min(...ws.map(w => w.y))
    // how far the line falls to the right (a page laid askew on the scanner), from its first and last word
    const a = ws[0], z = ws[ws.length - 1], far = z.x + z.w / 2 - a.x - a.w / 2, mh = median(ws.map(w => w.h))
    const tilt = far > mh * 4 ? (z.y + z.h / 2 - a.y - a.h / 2) / far : 0
    out.push({ tilt, mh, words: ws.map(w => [w.x, w.y, w.w, w.h]), t: ws.map(w => w.t).join(' '), c: Math.min(...ws.map(w => w.c)), x, y, w: Math.max(...ws.map(w => w.x + w.w)) - x, h: Math.max(...ws.map(w => w.y + w.h)) - y })
  }
  for (const l of [...dropped.filter(top), ...lines, ...labels.flatMap(b => b.lines), ...dropped.filter(l => !top(l)), ...page.lines]) add(l.words ?? [])
  return out
}

// v52: the words as plain text, a caption as it is printed
export const printed = words => words.map(w => (w.p ?? w.say) + w.sep).join('').trim()

// ---------- the two views ----------
const STYLE_PAGE = `
  html, body { margin: 0 !important; padding: 0 !important; }
  svg.scan { display: block; width: 100%; height: auto; margin: 0 auto; }
  svg.scan text { fill: transparent; white-space: pre; font-family: system-ui, -apple-system, sans-serif; cursor: text; }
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
      + ` lengthAdjust="spacingAndGlyphs" data-b="${w.x.toFixed(1)},${w.y.toFixed(1)},${w.w.toFixed(1)},${w.h.toFixed(1)}" data-l="${w.line}"${w.p ? ` data-p="${esc(w.p)}"` : ''}>`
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
  const read = async i => {
    const page = await getPage(i)
    if (!page) throw new Error(`page ${i + 1} could not be read`)
    const near = (await Promise.all([i - 2, i - 1, i + 1, i + 2].filter(k => k >= 0 && k < count).map(peek))).filter(Boolean)
    return { page, words: layout(page, near).words }
  }
  const html = async i => {
    const { page, words } = await read(i)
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
    scanned: true,
    pageText: async i => printed((await read(i)).words),      // v52: the drawer's Copy text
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
