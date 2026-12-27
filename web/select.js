// select.js (v51, ER3, Marko 27.12.2026: "I can select text even on bitmaps, which are recognized by OCR, and just copy and paste"):
// what is selected in the book, as plain text in reading order, in every view. A drag selects (the web engine's own selection, also
// on a page picture, whose words are transparent text over the scan); a click stays what it is in reader.js. Command C and Command A
// come here from the menu (app/BookWebView.swift), the door's /words, /selection and /select too.
let getView = () => null
export const initSelect = v => { getView = v }
const docs = () => (getView()?.renderer?.getContents?.() ?? []).map(c => c.doc).filter(d => d?.body)
const SKIP = 'script,style,noscript,rt,rp'
const field = () => { const a = document.activeElement; return a?.matches?.('input,textarea') && a.offsetParent ? a : null }

// a book page has one selection at a time, also when two PDF pages stand side by side
export function watchSelect(doc) {
  doc.addEventListener('mousedown', () => clear(doc))
  if (doc.body?.classList.contains('scan')) return                       // the picture has its own orange (scan.js)
  const s = doc.createElement('style'); s.textContent = '::selection { background: #e9853b66 }'; (doc.head ?? doc.documentElement).append(s)
}
function clear(but) { for (const d of docs()) if (d !== but) d.getSelection()?.removeAllRanges() }

// a page picture: every word is an element of its own, so the engine would copy one word a line; its own text nodes between the
// words hold the spaces and the paragraph ends (scan.js, layout). A figure's caption is copied as printed, not as it is said
function textOf(doc) {
  const s = doc.getSelection()
  if (!s || s.isCollapsed || !s.rangeCount) return ''
  if (!doc.body.classList.contains('scan')) return s.toString().replace(/\u00AD/g, '')
  const f = s.getRangeAt(0).cloneContents()
  for (const t of f.querySelectorAll('[data-p]')) t.textContent = t.dataset.p
  return f.textContent
}
export function selected() {
  const f = field()
  if (f) return { ok: true, text: f.value.slice(f.selectionStart, f.selectionEnd) }
  const text = docs().map(textOf).filter(t => t.trim()).join('\n') || (document.getSelection()?.toString() ?? '')
  return { ok: true, text: text.trim() }
}

// Command A: the page shown. An EPUB's section is a whole chapter, so there it is the part on the screen
export function selectPage() {
  const f = field()
  if (f) { f.select(); return true }
  const all = docs(), shown = getView()?.lastLocation?.range
  for (const d of all) {
    const r = d.createRange()
    const scan = getView().book?.scanned
    if (!scan && shown?.startContainer?.ownerDocument === d) { r.setStart(shown.startContainer, shown.startOffset); r.setEnd(shown.endContainer, shown.endOffset) }
    else r.selectNodeContents(d.querySelector('svg.scan, .textLayer') ?? d.body)
    put(d, r)
  }
  return all.length > 0
}
function put(d, r) {
  d.dispatchEvent(new Event('keyup'))          // foliate follows a selection made while a key is down to its end: a page turn
  const s = d.getSelection(); s.removeAllRanges(); s.addRange(r)
}

// ---------- the door ----------
// every word of a document: { t, node, s, e }
function wordsOf(doc) {
  const out = [], w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  let n
  while ((n = w.nextNode())) {
    if (n.parentElement?.closest(SKIP)) continue
    for (const m of n.nodeValue.matchAll(/\S+/g)) out.push({ t: m[0], node: n, s: m.index, e: m.index + m[0].length })
  }
  return out
}
// a word's box in the window's points (the book is in a frame, which can be scaled)
function boxOf(doc, w) {
  const f = doc.defaultView.frameElement, a = f.getBoundingClientRect(), k = a.width / (f.clientWidth || a.width)
  let b
  if (w.node.parentElement.closest('svg.scan')) b = w.node.parentElement.getBoundingClientRect()
  else { const r = doc.createRange(); r.setStart(w.node, w.s); r.setEnd(w.node, w.e); b = r.getBoundingClientRect() }
  return { x: a.left + b.left * k, y: a.top + b.top * k, w: b.width * k, h: b.height * k }
}
const shownWords = () => docs().flatMap(doc => wordsOf(doc).map(w => ({ ...w, doc, box: boxOf(doc, w) })))
  .filter(({ box: b }) => b.w > 0 && b.x >= 0 && b.y >= 0 && b.x + b.w <= innerWidth && b.y + b.h <= innerHeight)
export const words = () => ({ ok: true, words: shownWords().map(({ t, box }) => ({ t, ...box })) })
// from word to word as shown ("carried" is found, then the first `to` at or after it); from_n / to_n = the n-th of the same word
export function select({ from, to, from_n = 1, to_n = 1, page, none }) {
  if (none) { clear(); document.getSelection()?.removeAllRanges(); return selected() }
  if (page) return selectPage() ? selected() : { ok: false, message: 'no page is open' }
  const all = shownWords(), nth = (list, t, n) => list.filter(w => w.t === t)[n - 1]
  const a = nth(all, from, from_n), b = a && nth(all.slice(all.indexOf(a)), to ?? from, to_n)
  if (!a || !b || a.doc !== b.doc) return { ok: false, message: `not on the page shown: ${!a ? from : to}` }
  const r = a.doc.createRange(); r.setStart(a.node, a.s); r.setEnd(b.node, b.e)
  clear(a.doc); put(a.doc, r)
  return selected()
}
