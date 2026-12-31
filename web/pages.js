// pages.js (v52, ER3b, Marko 27.12.2026: "add to my ebook reader also page view, same as we have this in Preview: side drawer with all
// the pages. And then I can select pages and then copy, and then the whole text from the page will be copied"; and "clicking outside
// of the book on the left side, page back. Right side, page forward").
// A page = what the reader's /state calls a page: a page of a PDF, a scan or a comic; in an EPUB, MOBI or FB2 (no fixed pages) one
// part of the file, usually a chapter. Pictures of real pages and their text come from the app (app/Scan.swift, off its main thread;
// a page without text goes through the Mac's OCR); a chapter is drawn here as its first words. Only cells near the screen are drawn.
import { layout, printed } from './scan.js'
const $ = s => document.querySelector(s)
const native = window.webkit?.messageHandlers
const ask = m => native?.scan?.postMessage(m) ?? Promise.resolve(null)

let getView = () => null, pageNow = () => 0
let open = false, active = false, cells = [], sel = new Set(), anchor = 0, real = false, job = 0
let t0 = 0, openMs = 0, firstMs = 0, seen = null
const near = new Set()
const count = () => getView()?.book?.sections?.length ?? 0

export function initPages(v, now) {
  getView = v; pageNow = now
  $('#pagesLink').onclick = () => drawer(!open)
  document.addEventListener('mousedown', e => { if (!e.target.closest?.('#pageMenu')) menu(null); active = !!e.target.closest?.('#pages,#pageMenu') }, true)
  const list = $('#pgList')
  list.addEventListener('mousedown', e => e.preventDefault())          // a shift click never selects the numbers as text
  list.addEventListener('click', e => { const c = e.target.closest('.pg-cell'); if (c) press(cells.indexOf(c), e) })
  list.addEventListener('contextmenu', e => {
    e.preventDefault()
    const c = e.target.closest('.pg-cell'), i = cells.indexOf(c)
    if (i < 0) return
    if (!sel.has(i)) { sel = new Set([i]); anchor = i; paint() }
    menu(e)
  })
  $('#pgCopy').onclick = () => { menu(null); native?.mantra?.postMessage({ type: 'copyPages' }) }
}
export const bookPressed = () => { active = false; menu(null) }         // a press in the book: Command C and A mean the book again

export function drawer(on) {
  open = !!on; if (!open) { active = false; menu(null) }
  localStorage.pagesOpen = open ? '1' : ''
  $('#pages').classList.toggle('show', open); $('#pagesLink').classList.toggle('here', open)
  if (open) { $('#toc').classList.remove('show'); $('#tocLink').classList.remove('here'); build() }
  return true
}
// another book
export async function pagesReset() { sel.clear(); anchor = 0; job++; clear(); say(''); if (window.mantraPhone) drawer(false); else if (open || localStorage.pagesOpen) drawer(true) }      // 56.8: on a phone the drawer lies over the book, so a new book begins without it
function clear() { seen?.disconnect(); near.clear(); cells = []; $('#pgList').replaceChildren() }

async function build() {
  const v = getView(), n = count()
  if (cells.length || !n) return mark(true)
  t0 = performance.now(); openMs = firstMs = 0
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div'); c.className = 'pg-cell'
    c.innerHTML = '<div class="pg-pic"><div class="pg-sheet"></div></div><div class="pg-no"></div>'
    c.lastChild.textContent = i + 1; cells.push(c)
  }
  $('#pgList').append(...cells)
  mark(true); paint()
  requestAnimationFrame(() => setTimeout(() => { openMs = Math.max(1, Math.round(performance.now() - t0)) }))
  const mine = cells
  real = !!v.book.scanned
  // 56.8: a PDF whose file was not ready at the first asking was drawn as empty sheets for good: it is asked again
  for (let k = 0; !real && k < (native && !v.renderer?.setStyles ? 5 : 1); k++) {
    if (k) await new Promise(ok => setTimeout(ok, 500 * k))
    real = (await soon(ask({ type: 'pagesInfo' }), 15000))?.count === n
    if (v !== getView() || cells !== mine) return
  }
  if (!real) names(v)
  seen = new IntersectionObserver(es => {
    for (const e of es) { const i = cells.indexOf(e.target); e.isIntersecting ? near.add(i) : near.delete(i) }
    draw(); draw()
  }, { root: $('#pgList'), rootMargin: '300px 0px' })
  for (const c of cells) seen.observe(c)
}
// the contents' name of a chapter beside its number
function names(v) {
  const walk = a => { for (const t of a ?? []) {
    try { const c = cells[v.book.resolveHref?.(t.href)?.index]; if (c && !c.title && t.label) { c.title = t.label.trim(); c.lastChild.textContent += ' · ' + c.title } } catch {}
    walk(t.subitems)
  } }
  walk(v.book.toc)
}
// an answer that never comes must not stop the pictures after it
const soon = (p, ms) => Promise.race([p, new Promise(ok => setTimeout(ok, ms, null))])
let drawing = 0
async function draw() {
  if (drawing >= 2) return
  const i = [...near].sort((a, b) => a - b).find(k => cells[k] && !cells[k].dataset.d)
  if (i == null) return
  const c = cells[i]; c.dataset.d = '1'; drawing++
  try {
    let el
    if (real) {
      const src = (await soon(ask({ type: 'thumb', i }), 12000))?.src
      if (!src) throw new Error('no picture of page ' + (i + 1))
      el = new Image(); el.src = src; await el.decode()
    } else el = await card(i)
    if (el) { el.classList.add('pg-img'); c.firstChild.replaceChildren(el) }
    c.dataset.d = '2'; if (!firstMs) firstMs = Math.max(1, Math.round(performance.now() - t0))
  } catch {                                                             // 56.8: asked again, three times in all; before, one miss left the sheet empty for good
    const tries = c.dataset.tries = Number(c.dataset.tries || 0) + 1
    if (tries < 3) setTimeout(() => { delete c.dataset.d; draw() }, 600 * tries); else c.dataset.d = '2'
  }
  drawing--; draw()
}
async function card(i) {
  const t = await chapterText(i, 700)
  if (!t && i < 2) {                                                    // a cover: a picture and no words
    const b = await getView().book.getCover?.()
    if (b instanceof Blob) { const im = new Image(), u = URL.createObjectURL(b); im.src = u; await im.decode().finally(() => URL.revokeObjectURL(u)); return im }
  }
  const d = document.createElement('div'); d.className = 'pg-sheet'; d.textContent = t; return d
}

// ---------- the page he is on, the pages selected ----------
let marked = -1
export function mark(jump) {
  if (!open || !cells.length) return
  const i = pageNow()
  if (i === marked && !jump) return
  marked = i
  cells.forEach((c, k) => c.classList.toggle('here', k === i))
  const c = cells[i], l = $('#pgList')
  if (!c) return
  const y = c.offsetTop - l.offsetTop
  if (jump) l.scrollTop = y - (l.clientHeight - c.offsetHeight) / 2
  else if (y < l.scrollTop) l.scrollTop = y - 8
  else if (y + c.offsetHeight > l.scrollTop + l.clientHeight) l.scrollTop = y + c.offsetHeight - l.clientHeight + 8
}
function paint() {
  cells.forEach((c, k) => c.classList.toggle('sel', sel.has(k)))
  say(sel.size > 1 ? `${sel.size} pages selected` : '')
}
const say = t => { $('#pgLine').textContent = t; $('#pgLine').title = t }
function press(i, e) {
  if (e.button !== 0 || e.ctrlKey) return
  if (e.metaKey) { sel.has(i) ? sel.delete(i) : sel.add(i); anchor = i; return paint() }
  if (e.shiftKey) { const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)]; sel = new Set(Array.from({ length: b - a + 1 }, (_, k) => a + k)); return paint() }
  sel = new Set([i]); anchor = i; paint()
  getView()?.goTo(i)?.catch?.(console.error)
}
export const drawerHasKeys = () => open && active && !document.activeElement?.matches?.('input,textarea')
export const canCopyPages = () => drawerHasKeys() && sel.size > 0
export function selectPages({ pages, all, none } = {}) {
  const n = count(), want = none ? [] : all ? Array.from({ length: n }, (_, i) => i) : (pages ?? []).map(p => p - 1)
  if (!n || want.some(i => !(Number.isInteger(i) && i >= 0 && i < n))) return { ok: false, message: n ? `pages 1 to ${n}` : 'no book is open' }
  sel = new Set(want); anchor = want[0] ?? 0; active = open; paint()
  return { ok: true, selected: chosen() }
}
const chosen = () => [...sel].sort((a, b) => a - b).map(i => i + 1)
function menu(e) {
  const m = $('#pageMenu'); m.classList.toggle('show', !!e)
  if (!e) return
  $('#pgCopy').textContent = sel.size > 1 ? `Copy text of ${sel.size} pages` : 'Copy text'
  m.style.left = Math.min(e.clientX, innerWidth - m.offsetWidth - 8) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 8) + 'px'
}

// ---------- the text ----------
const BLOCK = /^(address|article|aside|blockquote|body|caption|center|dd|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|title|tr|ul|subtitle|stanza|v)$/i
async function chapterText(i, max = Infinity) {
  const doc = await getView().book.sections[i].createDocument?.(), root = doc?.body ?? doc?.querySelector?.('body')
  let out = ''
  const walk = n => {
    for (const c of n.childNodes) {
      if (out.length > max) return
      if (c.nodeType === 3 || c.nodeType === 4) { const t = c.nodeValue.replace(/\s+/g, ' '); out += /\s$/.test(out) ? t.trimStart() : t }
      else if (c.nodeType === 1) {
        const name = c.localName
        if (/^(script|style|noscript|rt|rp|head)$/i.test(name)) continue
        if (/^br$/i.test(name)) { out += '\n'; continue }
        const b = BLOCK.test(name); if (b && out && !out.endsWith('\n')) out += '\n'
        walk(c)
        if (b && !out.endsWith('\n')) out += '\n'; else if (/^(td|th)$/i.test(name)) out += ' '
      }
    }
  }
  if (root) walk(root)
  return out.replace(/\u00AD/g, '').replace(/ +\n/g, '\n').trim()
}
async function pageText(i) {
  const book = getView().book
  if (book.pageText) return book.pageText(i)                            // a scan: as it is read (scan.js)
  if (!real && (await ask({ type: 'pagesInfo' }))?.count !== count()) return chapterText(i)
  const r = await ask({ type: 'pageText', i })
  return (r?.text ?? (r?.page ? printed(layout(r.page).words) : '')).replace(/\u00AD/g, '').trim()
}
// the selected pages, in page order, a blank line between; a newer copy or another book ends it (null)
export async function pagesText() {
  const mine = ++job, want = chosen(), out = []
  if (!want.length) return { ok: false, message: 'no page is selected' }
  let last = performance.now()
  for (const [k, n] of want.entries()) {
    const slow = setTimeout(() => { if (mine === job) say(`reading the text: ${k + 1} of ${want.length}`) }, 300)
    let t = ''
    try { t = await pageText(n - 1) } catch (e) { console.error(e) }
    clearTimeout(slow)
    if (mine !== job) return { ok: false, message: 'stopped: a newer copy or another book' }
    if (t) out.push(t)
    if (performance.now() - last > 40) { await new Promise(r => setTimeout(r)); last = performance.now() }   // the window stays alive
  }
  const none = want.length - out.length
  if (!out.length) { say('no text on these pages'); return { ok: false, message: 'no text on these pages' } }
  return { ok: true, text: out.join('\n\n'), pages: want, line: `text of ${out.length} ${out.length > 1 ? 'pages' : 'page'} copied${none ? `, ${none} without text` : ''}` }
}
export const pagesSay = t => { say(t); return true }

export function pagesState() {
  const box = e => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height } }
  const l = $('#pgList').getBoundingClientRect(), m = $('#pageMenu')
  const shown = !open ? [] : cells.map((c, i) => ({ page: i + 1, ...box(c), drawn: c.dataset.d === '2' })).filter(b => b.y < l.bottom && b.y + b.h > l.top)
  return { ok: true, open, active: drawerHasKeys(), count: count(), kind: real || getView()?.book?.scanned ? 'page' : 'chapter', current: pageNow() + 1, selected: chosen(), shown,
           drawn: cells.filter(c => c.dataset.d === '2').length, open_ms: openMs, first_ms: firstMs, line: $('#pgLine').textContent,
           menu: m.classList.contains('show') ? box($('#pgCopy')) : null, box: pageBox() }
}

// ---------- the dark beside the page ----------
// where the page stands in the window: the scan's picture, the PDF's sheets, or an EPUB's columns of text
export function pageBox() {
  let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity
  for (const { doc } of getView()?.renderer?.getContents?.() ?? []) {
    const f = doc?.defaultView?.frameElement
    if (!f) continue
    let b = f.getBoundingClientRect()
    if (!b.width) continue
    const pic = doc.querySelector('svg.scan image')
    if (pic) { const p = pic.getBoundingClientRect(); b = { left: b.left + p.left, right: b.left + p.right, top: b.top + p.top, bottom: b.top + p.bottom } }
    else if (getView().renderer.localName === 'foliate-paginator') {
      const pad = parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).paddingLeft) || 0
      const c = f.parentElement.parentElement.getBoundingClientRect(); b = { left: c.left + pad, right: c.right - pad, top: c.top, bottom: c.bottom }
    }
    L = Math.min(L, b.left); R = Math.max(R, b.right); T = Math.min(T, b.top); B = Math.max(B, b.bottom)
  }
  return R > L ? { x: L, y: T, w: R - L, h: B - T } : null
}
// -1 = left of the page, 1 = right of it, 0 = on it (or straight above or below)
export function sideOf(x) { const b = pageBox(); return !b ? 0 : x < b.x ? -1 : x > b.x + b.w ? 1 : 0 }
