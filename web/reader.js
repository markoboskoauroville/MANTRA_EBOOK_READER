// Ebook Reader (Mantra): the page. Every format is read by foliate-js (web/foliate, MIT, unchanged).
// Swift (app/Reader.swift) calls window.mantraOpen(url, name, key, lastCfi, fontSize); this page posts
// {type:'open'} and {type:'place', key, cfi, fraction} back through webkit.messageHandlers.mantra.
// In a plain browser (testing) the Open link is a file input and the place is kept in localStorage.
import './polyfill.js'
import { makeBook } from './foliate/view.js'
import { makeScanBook, exportLines } from './scan.js'
import { makeTextBook } from './pdftext.js'
import { isFixed, indexOf, wrapPDF, dressPage } from './pdfpage.js'
import { initSpeech, want, readingPage, redrawn, reading, highlightCSS, toggle as readToggle, step as readStep, reset as readReset, onLoad as readOnLoad, warm as readWarm, watchNav, onRelocate as readRelocate, readFrom, settings, doorState, setEngine, setVoice, setSpeed, stepSpeed, openSpeed, setBook, chooseVoice, sampleVoice, switchEngine } from './speech.js'
import { voiceWindow, filterVoices, voicesState, rateVoice, pressStar } from './voicewindow.js'
import { prepLook, prepStart, prepStop, prepState, prepContents } from './prepare.js'
import { initSelect, watchSelect, selected, selectPage, select, words } from './select.js'
import { initPages, drawer, drawerHasKeys, canCopyPages, selectPages, pagesText, pagesSay, pagesState, pagesReset, bookPressed, mark, sideOf } from './pages.js'
import { startOutStrip, openOut } from './outstrip.js'
import { flatSelect, closeAll } from './flatselect.js'

const $ = s => document.querySelector(s)
const native = window.webkit?.messageHandlers?.mantra
const post = m => native?.postMessage(m)

let view = null, key = '', voiceKey = '', fontSize = Number(localStorage.fontSize || 110), saveTimer = 0
// v14 (R10, rule no-serif-no-glass): the book's text is sans unless he chooses SERIF in Settings
let face = localStorage.bookFace === 'serif' ? 'serif' : 'sans'
const SANS = 'system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif'

const bookCSS = () => `
  html { color-scheme: dark; }
  html, body { background: #1e1a16 !important; color: #e9e0d0 !important; }
  body { font-size: ${fontSize}% !important; }
  ${face === 'sans' ? `body, h1, h2, h3, h4, h5, h6, p, span, div, li, td, th, dt, dd, blockquote, em, strong, b, i, small, font, a, cite, q, sup, sub { font-family: ${SANS} !important; }` : ''}
  p, li, blockquote, dd { line-height: 1.55; text-align: ${window.mantraPhone ? 'start' : 'justify'}; hyphens: auto; -webkit-hyphens: auto; widows: 2; orphans: 2; }
  a:link, a:visited { color: #ffb56b !important; }
  h1, h2, h3, h4, h5, h6, p, span, div, li, td, th, dt, dd, blockquote, em, strong, b, i, small, font { color: inherit !important; background-color: transparent !important; }
  img, svg { max-width: 100%; }
  pre { white-space: pre-wrap !important; }
  ${highlightCSS}
  [align="left"] { text-align: left; } [align="right"] { text-align: right; } [align="center"] { text-align: center; }
`

// v4: a scanned book (app/Scan.swift recognises the pages, scan.js lays them out). scan = the open one, or null
const scanAsk = m => window.webkit?.messageHandlers?.scan?.postMessage(m) ?? Promise.resolve(null)
let scan = null
// a text PDF has the same two views as a scan: PAGE (as printed) and TEXT (pdftext.js); the choice is kept per book. Only on the phone so far
let pdf = null                                 // { file, name, key, view } of the open one
const pdfView = k => window.mantraPhone && localStorage['pdfView:' + k] === 'text' ? 'text' : 'page'

const lang = x => !x ? '' : typeof x === 'string' ? x : x[Object.keys(x)[0]]
const people = a => (Array.isArray(a) ? a : [a]).filter(Boolean)
  .map(p => typeof p === 'string' ? p : lang(p.name)).join(', ')

function showError(text) {
  $('#empty').style.display = ''
  $('#err').textContent = text
}

function tocList(items, level = 0, out = []) {
  for (const it of items ?? []) {
    out.push({ label: (it.label || '').trim(), href: it.href, level })
    tocList(it.subitems, level + 1, out)
  }
  return out
}

let tocFlat = [], tocHere = null              // v32: the contents as one list, and the chapter the page is in

// v32: Down = the next chapter of the contents, Up = the previous one (Left / Right stay page by page)
// v33: the footer is in one of two modes; reading aloud from BOOK moves it to AUDIO, BOOK stops the voice
let mode = localStorage.footMode === 'audio' ? 'audio' : 'book'
const modeLog = []
// v39: the last presses on the window's own page (not the book), for the door's /state: what a click really reached
const pressLog = []
document.addEventListener('mousedown', e => {
  const t = e.target, d = t?.tagName ? t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') + (t.className && typeof t.className === 'string' ? '.' + t.className.trim().split(/\s+/).join('.') : '') : String(t)
  const top = document.elementFromPoint(e.clientX, e.clientY)
  pressLog.push(`${new Date().toISOString().slice(11, 23)} ${Math.round(e.clientX)},${Math.round(e.clientY)} ${d} top=${top?.tagName?.toLowerCase()}${top?.id ? '#' + top.id : ''} vh=${innerHeight}`)
  if (pressLog.length > 10) pressLog.shift()
}, true)                                  // v38: who changed the mode, for the door's /state
function setMode(m, why = '') {
  if (m !== 'book' && m !== 'audio') return false
  modeLog.push(new Date().toISOString().slice(11, 23) + ' ' + m + ' ' + why); if (modeLog.length > 12) modeLog.shift()
  if (m === 'book' && doorState().playing) readToggle()
  mode = m; localStorage.footMode = m
  const f = document.querySelector('footer')
  f.classList.toggle('mode-book', m === 'book'); f.classList.toggle('mode-audio', m === 'audio')
  for (const e of document.querySelectorAll('[data-mode]')) e.classList.toggle('chosen', e.dataset.mode === m)
  return true
}
function readGo() { if (!doorState().playing && mode !== 'audio') setMode('audio', 'read'); readToggle() }

function chapterStep(dir) {
  if (!view || !tocFlat.length) return
  const i = tocFlat.findIndex(t => t.href === tocHere)
  const j = i < 0 ? (dir > 0 ? 0 : -1) : i + dir
  if (j < 0 || j >= tocFlat.length) return
  view.goTo(tocFlat[j].href).catch(console.error)
}

function buildToc(book) {
  const nav = $('#toc'); nav.innerHTML = ''
  tocFlat = tocList(book.toc).filter(t => t.href); tocHere = null
  for (const it of tocList(book.toc)) {
    const a = document.createElement('a')
    a.textContent = it.label || '—'
    a.className = 'lv' + Math.min(it.level, 3)
    a.dataset.href = it.href
    a.onclick = () => view.goTo(it.href).catch(console.error)
    nav.append(a)
  }
}

function relocate({ detail }) {
  const { fraction = 0, tocItem, location, cfi } = detail
  readRelocate()                               // v24 (R6): a page that was opening is now laid out (Play may wait on it)
  readWarm()                                   // v18 (R6): the page's first sentences made now, so Play sounds at once
  mark()                                       // v52: the page he is on, in the drawer
  prepLook()                                   // v50 (ER2c): is the chapter shown prepared?
  $('#bar i').style.width = (fraction * 100).toFixed(2) + '%'
  const pct = Math.round(fraction * 100) + '%'
  const label = tocItem?.label?.trim() ?? ''
  tocHere = tocItem?.href ?? null
  $('#where').textContent = (label ? label + ' · ' : '') + pct
  $('#where').title = label                  // v3 leftover 2: a long chapter ends in an ellipsis; the full name on hover
  for (const a of document.querySelectorAll('#toc a')) a.classList.toggle('here', a.dataset.href === tocItem?.href)
  clearTimeout(saveTimer)
  if (reading()) return                      // while reading aloud, the place is the sentence being read (speech.js)
  saveTimer = setTimeout(() => savePlace(cfi), 400)
}

const pageOf = cfi => { const m = /^epubcfi\(\/6\/(\d+)/.exec(cfi || ''); return m ? m[1] / 2 - 1 : null }
function savePlace(cfi) {
  if (!cfi) return
  if (pdf?.view === 'text') { if (cfi.includes('!')) localStorage['textPlace:' + key] = cfi; cfi = `epubcfi(/6/${(pageOf(cfi) + 1) * 2})` }
  if (native) post({ type: 'place', key, cfi })
  else localStorage['place:' + key] = cfi
}

function keys(e) {
  if (e.target?.closest?.('select,input,textarea') || e.target?.isContentEditable) return
  // v42: Space by mode. READ: Space = next page, Control+Space (or Shift+Space) = the page before. AUDIO: Space = play / pause
  if (e.key === ' ' && !e.metaKey && !e.altKey) {
    e.preventDefault()
    if (mode === 'audio') { if (!e.ctrlKey && !e.shiftKey) readToggle() }
    else (e.ctrlKey || e.shiftKey) ? view?.prev() : view?.next()
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === 'r' || e.key === 'a') { setMode(e.key === 'r' ? 'book' : 'audio', 'key'); return }   // v42: R = READ, A = AUDIO
  else if (mode === 'audio' && (e.key === '-' || e.key === '+' || e.key === '=')) stepSpeed(e.key === '-' ? -1 : 1)   // v45
  else if (e.key === '[') readStep(-1)
  else if (e.key === ']') readStep(1)
  else if (e.key === 'Escape') {
    // v26: the bar back; v27: the page takes the key, so macOS does not also leave full screen (UI back, still full screen)
    if (document.body.classList.contains('bare')) { e.preventDefault(); e.stopPropagation(); setBare(false) } else settings(false)
  }
  else if (['ArrowLeft', 'PageUp', 'h'].includes(e.key)) view?.goLeft()
  else if (['ArrowRight', 'PageDown', 'l'].includes(e.key)) { e.preventDefault(); view?.goRight() }
  else if (['ArrowDown', 'j'].includes(e.key)) { e.preventDefault(); chapterStep(1) }    // v32: next chapter
  else if (['ArrowUp', 'k'].includes(e.key)) { e.preventDefault(); chapterStep(-1) }     // v32: previous chapter
}

let opening = 0
async function open(file, name, bookKey, lastCfi, startIndex) {
  const mine = ++opening, late = () => mine !== opening     // another book was asked for while this one was being opened: that one stays
  $('#err').textContent = ''
  if (!file?.sections) {
    scan = null
    pdf = /\.pdf$/i.test(name || '') ? { file, name, key: bookKey || name, view: pdfView(bookKey || name) } : null
    showScanNav()
  } else pdf = null
  voiceKey = scan ? scan.key : (bookKey || name || '')
  readReset(); clearTimeout(saveTimer)                       // the place of the book left is not the new one's
  try { view?.renderer?.destroy?.() } catch {}              // or it goes on watching the window's size, with its page gone
  view?.remove()
  view = document.createElement('foliate-view')
  $('#page').append(view)
  key = bookKey || name || ''
  try {
    // v51: pdf.js's worker gets the functions this Mac's web engine lacks (foliate/pdf.js names the worker when it is loaded)
    if (/\.pdf$/i.test(name || '')) { await import('./foliate/pdf.js'); globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./pdfworker.js', import.meta.url).toString() }
    if (late()) return
    if (pdf?.view === 'text') { const b = await makeBook(file); if (late()) return; wrapPDF(b); file = makeTextBook(b) }
    if (/\.txt$/i.test(name || '') && !file?.sections) { const t = await (typeof file === 'string' ? (await fetch(file)).text() : file.text()); const { makeNote } = await import('./note.js'); if (late()) return; file = makeNote(t) }
    const it = view; await it.open(file)
    if (late()) return
  } catch (e) {
    if (late()) return
    view.remove(); view = null
    showError(`${name || 'This file'} could not be opened: ${e.message || e}`)
    return
  }
  $('#empty').style.display = 'none'
  const { book } = view
  setBook(scan ? null : book.metadata?.language)   // v47: a scan's language is only the OCR's setting
  if (pdf?.view === 'page') wrapPDF(book, redrawn)            // v56
  const r = view.renderer
  if (isFixed(r)) {                           // v56: Play begins on the page asked for, or on the first of the two turned to
    const { goTo, next, prev } = r
    r.goTo = async t => { const x = await t; want(x?.index ?? null); return goTo.call(r, x) }
    r.next = () => { want(null); return next.call(r) }; r.prev = () => { want(null); return prev.call(r) }
  }
  watchNav(view)                              // v24 (R6): Play knows when a page is still opening
  const picture = scan?.view === 'page'      // the scanned page itself: one page, as large as the window allows
  view.renderer.setAttribute('margin', picture ? '14px' : '48px')
  view.renderer.setAttribute('gap', picture ? '2%' : '7%')
  view.renderer.setAttribute('max-inline-size', picture ? '2400px' : '680px')
  view.renderer.setAttribute('max-column-count', picture ? '1' : '2')
  view.renderer.setStyles?.(bookCSS())
  view.addEventListener('relocate', relocate)
  if (native) view.addEventListener('external-link', e => { e.preventDefault(); post({ type: 'link', href: e.detail.href_ }) })
  view.addEventListener('load', ({ detail: { doc, index } }) => {
    if (isFixed(view.renderer)) dressPage(doc, index, highlightCSS)      // v56: the renderer has no setStyles()
    doc.addEventListener('keydown', keys); watchSelect(doc)
    doc.addEventListener('mousedown', pageDown); doc.addEventListener('click', pageClick); doc.addEventListener('dblclick', pageDouble)   // v26
    doc.addEventListener('contextmenu', pageBack); doc.addEventListener('wheel', pageWheel, { passive: false })   // v37
    readOnLoad(); readWarm()
  })
  const title = lang(book.metadata?.title) || name || 'Untitled'
  const who = people(book.metadata?.author)
  $('#title').innerHTML = ''
  $('#title').append(title)
  if (who) { const s = document.createElement('small'); s.textContent = who; $('#title').append(s) }
  document.title = title
  buildToc(book); pagesReset()
  if (!lastCfi && !native) lastCfi = localStorage['place:' + key]
  if (pdf?.view === 'text') {                   // the app keeps the page; the place inside its text is kept here
    const fine = localStorage['textPlace:' + key], at = startIndex ?? pageOf(lastCfi)
    if (fine?.includes('!') && pageOf(fine) === at) { lastCfi = fine; startIndex = null } else { startIndex = at; lastCfi = '' }
  }
  await view.init({ lastLocation: lastCfi || startIndex || null, showTextStart: !lastCfi && !startIndex })
}

// ---------- v4: scanned books ----------
// info from the app: { token, name, key, count, base, view ('page'|'text'), lang, langs, unsupported, place }
const blobs = []
async function openScan(info) {
  const pages = new Map()
  const keep = (i, p) => { if (p) pages.set(i, p); return p ?? null }
  const getPage = async i => pages.get(i) ?? keep(i, (await scanAsk({ type: 'page', i }))?.page)
  const peek = async i => pages.get(i) ?? keep(i, (await scanAsk({ type: 'peek', i }))?.page)
  const image = async i => {
    const u = URL.createObjectURL(await (await fetch(info.base + i + '.jpg')).blob())
    blobs.push(u); while (blobs.length > 12) URL.revokeObjectURL(blobs.shift())
    return u
  }
  scan = { ...info }
  showScanNav()
  const book = makeScanBook({ count: info.count, title: info.name.replace(/\.[^.]+$/, ''), lang: info.lang === 'auto' ? 'en' : info.lang.split('-')[0],
                              view: info.view, getPage, peek, image })
  const at = info.index ?? null
  await open(book, info.name, info.key + '|' + info.view, at == null ? info.place : '', at ?? undefined)
}

function showScanNav() {
  $('#scanNav').hidden = !scan && !(pdf && window.mantraPhone)
  for (const e of document.querySelectorAll('[data-view]')) e.classList.toggle('chosen', e.dataset.view === (scan ?? pdf)?.view)
  $('#ocrRow').hidden = !scan
  if (!scan) return
  const sel = $('#ocrLang')
  sel.innerHTML = ''
  sel.append(new Option(window.mantraPhone ? 'Automatic (Latin letters)' : 'Automatic (the Mac finds the language)', 'auto', false, scan.lang === 'auto'))
  for (const l of scan.langs || []) sel.append(new Option(l, l, false, l === scan.lang))
  for (const l of scan.unsupported || []) sel.append(new Option(l + ' (not recognised)', 'x:' + l))
  $('#ocrNote').textContent = ''
}

async function switchView(v) {
  if (!scan && pdf && window.mantraPhone && pdf.view !== v) {
    const { file, name, key: k } = pdf, on = doorState().playing, i = pageNow()
    localStorage['pdfView:' + k] = v
    await open(file, name, k, '', Math.max(0, i))
    if (on) readToggle()                        // it was reading: it goes on, from the top of the same page
    return
  }
  if (!scan || scan.view === v) return
  const index = view?.renderer?.getContents?.()?.[0]?.index ?? 0
  const r = await scanAsk({ type: 'view', view: v })
  await openScan({ ...scan, view: v, index, place: r?.place })
}

async function setOcrLang(l) {
  if (!scan) return
  if (l.startsWith('x:')) {
    $('#ocrNote').textContent = `${l.slice(2)}: this language is not recognised by the ${window.mantraPhone ? "phone's" : "Mac's"} OCR. The book stays on Automatic.`
    $('#ocrLang').value = scan.lang
    return
  }
  const index = view?.renderer?.getContents?.()?.[0]?.index ?? 0
  const r = await scanAsk({ type: 'setLang', lang: l })
  if (r?.info) await openScan({ ...r.info, index })
}

// the app reports the background OCR: "recognised 37 of 412 pages", gone a moment after the last one
let ocrTimer = 0
window.mantraScanProgress = (done, total) => {
  clearTimeout(ocrTimer)
  $('#ocr').textContent = scan ? `recognised ${done} of ${total} pages` : ''
  if (done >= total) ocrTimer = setTimeout(() => { $('#ocr').textContent = '' }, 4000)
}
// v53 (ER5a): the small PDF: its lines in reading order, and how far it is
window.mantraExportLines = exportLines
window.mantraExport = s => {
  const e = $('#exp'), mb = n => (n / 1e6).toFixed(1) + ' MB'
  const link = (t, type) => { const a = document.createElement('a'); a.className = 'mp-link'; a.textContent = t; a.onclick = () => { post({ type }); if (type === 'exportShow') e.textContent = '' }; e.append(' ', a) }
  e.title = s.note || ''
  if (s.running) { e.textContent = `small PDF: ${s.step} page ${s.done} of ${s.total}`; return link('Stop', 'exportStop') }
  if (!s.ok) { e.textContent = 'small PDF: ' + s.message; return setTimeout(() => { e.textContent = '' }, 8000) }
  e.textContent = `small PDF: ${mb(s.before)} to ${mb(s.after)}` + (s.picture_pages?.length ? `, ${s.picture_pages.length} pages kept as pictures` : ''); link('Show', 'exportShow')
}
window.mantraOpenScan = (info, size) => {
  if (size) fontSize = size
  return openScan(info)
}

function setFont(d) {
  fontSize = Math.max(70, Math.min(220, fontSize + d))
  localStorage.fontSize = fontSize
  view?.renderer.setStyles?.(bookCSS())
  post({ type: 'font', size: fontSize })
}

// Swift entry point: the book is served by the app at mantra://book/<token>
window.mantraOpen = (url, name, bookKey, lastCfi, size) => {
  if (size) fontSize = size
  return open(url, name, bookKey, lastCfi)
}

function askOpen() {
  if (native) return post({ type: 'open' })
  const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.epub,.mobi,.azw,.azw3,.fb2,.fbz,.cbz,.pdf' })
  inp.onchange = () => inp.files[0] && open(inp.files[0], inp.files[0].name, inp.files[0].name + ':' + inp.files[0].size)
  inp.click()
}

for (const e of document.querySelectorAll('[data-view]')) e.onclick = () => switchView(e.dataset.view)
$('#ocrLang').onchange = e => setOcrLang(e.target.value)
flatSelect($('#ocrLang'))
function setFace(f) {
  face = f; localStorage.bookFace = f
  for (const e of document.querySelectorAll('[data-face]')) e.classList.toggle('chosen', e.dataset.face === face)
  view?.renderer.setStyles?.(bookCSS())
}
for (const e of document.querySelectorAll('[data-face]')) e.onclick = () => setFace(e.dataset.face)
setFace(face)
// v14: the API door's /menu opens a flat menu for a picture of it OPEN (tests, no hand on the screen)
window.mantraMenu = async name => {
  closeAll()
  if (name === 'close') return true
  if (name === 'out') { await openOut(); return true }
  if (name === 'speed') { setMode('audio', 'door'); openSpeed(); return true }
  if (name === 'contents') { drawer(false); $('#toc').classList.add('show'); $('#tocLink').classList.add('here'); return true }
  if (name === 'voice') { setMode('audio', 'door'); voiceWindow(true); return true }   // v48
  const ids = { ocr: '#ocrLang' }
  if (!ids[name]) return false
  settings(true); await new Promise(r => setTimeout(r, 700))
  if (name === 'ocr') $('#ocrRow').hidden = false
  $(ids[name]).nextElementSibling?.querySelector('.fl-btn')?.click()
  return true
}
$('#openBtn').onclick = askOpen
$('#openLink').onclick = askOpen
$('#tocLink').onclick = () => { drawer(false); $('#toc').classList.toggle('show'); $('#tocLink').classList.toggle('here') }
$('#page').addEventListener('wheel', pageWheel, { passive: false })   // v37: the margins around the text too
$('#prevCh').onclick = () => chapterStep(-1)
$('#nextCh').onclick = () => chapterStep(1)
for (const e of document.querySelectorAll('[data-mode]')) e.onclick = () => setMode(e.dataset.mode, 'button')
setMode(mode, 'start')
$('#prev').onclick = () => view?.goLeft()
$('#next').onclick = () => view?.goRight()
$('#smaller').onclick = () => setFont(-10)
$('#bigger').onclick = () => setFont(10)
$('#bar').onclick = e => view?.goToFraction(e.offsetX / e.currentTarget.clientWidth)
document.addEventListener('keydown', keys)
window.mantraFont = setFont
const u = new URLSearchParams(location.search).get('url')
if (u) open(u, decodeURIComponent(u.split('/').pop()), u)
initSpeech(() => view, () => voiceKey, savePlace).finally(() => post({ type: 'ready' }))
startOutStrip(); initSelect(() => view)
const pageNow = () => readingPage() ?? view?.renderer?.getContents?.()?.[0]?.index ?? view?.renderer?.index ?? -1
initPages(() => view, pageNow)

// v9 (R9): the API door (app/Door.swift, 127.0.0.1:8974) works the reader through these, the same calls as the keys
// ---------- v26 (Marko 19.12 18:13): a click on the page pauses / plays, a double click shows the page alone, full screen ----------
// A click toggles only after the double-click time has passed with no second click (a double click never toggles twice);
// a drag (a selection), a selection left on the page, a link, a control: no toggle.
const DOUBLE_MS = () => window.mantraDoubleMs || 500          // the Mac's own double-click time, given by the app at start
let clickTimer = 0, downAt = null
const CONTROL = 'a,button,input,select,textarea,label,summary,[role=button],[contenteditable]'
// v27: a click that only clears a selection left on the page does not toggle either
function pageDown(e) { bookPressed(); pressLog.push(`${new Date().toISOString().slice(11, 23)} BOOK-DOC ${e.button} ${Math.round(e.clientX)},${Math.round(e.clientY)} ${e.target?.tagName}`); if (pressLog.length > 10) pressLog.shift()
  if (mode === 'book' && e.detail > 1) e.preventDefault()   // v37: quick clicks turn pages, never select a word
  downAt = { x: e.screenX, y: e.screenY, sel: !!e.target?.ownerDocument?.getSelection?.()?.toString().trim() } }
function pageClick(e) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
  if (e.target?.closest?.(CONTROL)) return
  const side = sideAt(e)
  if (e.detail > 1 && mode !== 'book' && !side) return
  if (downAt && (downAt.sel || Math.hypot(e.screenX - downAt.x, e.screenY - downAt.y) > 4)) return   // a drag, or a deselect
  if (e.target?.ownerDocument?.getSelection?.()?.toString().trim()) return                 // text selected
  clearTimeout(clickTimer)
  if (side) return turn(side)
  // v37: BOOK = a click is the next page, at once (two quick clicks = two pages); AUDIO = read from the word clicked
  // (after the double-click time: a double click is still the page alone)
  if (mode === 'book') { view?.next(); return }
  const doc = e.target?.ownerDocument, x = e.clientX, y = e.clientY
  clickTimer = setTimeout(() => { if (view && !readFrom(doc, x, y)) readGo() }, DOUBLE_MS())
}
// v52 (Marko 27.12.2026: "clicking outside of the book on the left side, page back. Right side, page forward"): the dark beside the
// page, in every view, READ and AUDIO. Part of it lies inside the book's own frame, so the side is measured, not taken from the target
const turn = side => side < 0 ? view?.goLeft() : side > 0 ? view?.goRight() : undefined
function sideAt(e) {
  const f = e.target?.ownerDocument?.defaultView?.frameElement
  if (!f) return sideOf(e.clientX)
  const a = f.getBoundingClientRect(); return sideOf(a.left + e.clientX * a.width / (f.clientWidth || a.width))
}
const OUTSIDE = '#toc,#pages,#empty,' + CONTROL
let outDown = null
$('main').addEventListener('mousedown', e => {
  if (e.button !== 0 || !view || e.target.closest(OUTSIDE)) { outDown = null; return }
  e.preventDefault()                                            // quick clicks select nothing
  outDown = { x: e.clientX, y: e.clientY, sel: !!selected().text }
  if (outDown.sel) select({ none: true })                       // as on the page: a click with a selection only clears it
})
$('main').addEventListener('click', e => {
  const d = outDown; outDown = null
  if (!d || d.sel || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return
  turn(sideOf(e.clientX))
})
// v37: the right button = the page before (no menu)
function pageBack(e) {
  pressLog.push(`${new Date().toISOString().slice(11, 23)} BOOK-DOC contextmenu`)
  if (e.target?.closest?.(CONTROL)) return
  e.preventDefault(); clearTimeout(clickTimer); view?.prev()
}
// v37: the wheel (and the SlimBlade's twist) turns pages: down / clockwise = forward, up / counter-clockwise = back.
// The movement is added up; one page per WHEEL_STEP of it, at most one turn per WHEEL_GAP ms (a trackpad's glide
// would otherwise run through the book)
const WHEEL_STEP = 40, WHEEL_GAP = 220
let wheelSum = 0, wheelLast = 0, wheelIdle = 0
function pageWheel(e) {
  if (!view || e.ctrlKey || e.target?.closest?.('#toc,#settings,#voiceWin,select,.fl-list')) return
  e.preventDefault()
  const d = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * (e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 400 : 1)
  pressLog.push(`${new Date().toISOString().slice(11, 23)} wheel ${e.deltaY.toFixed(1)}/${e.deltaX.toFixed(1)} m${e.deltaMode}`); if (pressLog.length > 10) pressLog.shift()
  if (!d) return                                                // v41: an empty event (a gesture's start) is no notch
  const fresh = !wheelIdle                                      // v38: the first notch after a still moment turns at once
  clearTimeout(wheelIdle); wheelIdle = setTimeout(() => { wheelSum = 0; wheelIdle = 0 }, 300)
  wheelSum += d
  if ((!fresh && Math.abs(wheelSum) < WHEEL_STEP) || performance.now() - wheelLast < WHEEL_GAP) return
  const fwd = wheelSum > 0
  wheelSum = 0; wheelLast = performance.now()
  fwd ? view.next() : view.prev()
}
function pageDouble(e) {
  clearTimeout(clickTimer)
  if (mode === 'book' || sideAt(e)) return                      // v37: BOOK clicks are pages; the page alone from AUDIO or ⤢
  if (e.target?.closest?.(CONTROL)) return
  e.target?.ownerDocument?.getSelection?.()?.removeAllRanges()                              // the word a double click selects
  setBare(true)
}
let full = false
// bare = the page alone: no top bar, no footer, no contents; the window goes full screen with it. Escape brings the UI back.
function setBare(on) {
  document.body.classList.toggle('bare', !!on)
  if (on) setFull(true)
}
function setFull(on) { if (on !== full) post({ type: 'fullscreen', on: !!on }) }
window.mantraFull = on => {                                     // the app: the window entered / left full screen
  full = !!on
  // v28: the four-corner sign; corners turned inward while full screen (leave)
  $('#fullLink path').setAttribute('d', full ? 'M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4' : 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4')
  $('#fullLink').title = full ? 'Leave full screen' : 'Full screen (a double click on the page: the page alone; Esc brings the bar back)'
  if (!full) document.body.classList.remove('bare')
}
$('#fullLink').onclick = () => setFull(!full)

window.mantraDoor = {
  selected, select, words,                                          // v51 (ER3)
  selectPage: () => drawerHasKeys() ? selectPages({ all: true }).ok : selectPage(),
  canCopyPages, selectPages, pagesText, pagesSay, drawer, pages: pagesState,   // v52 (ER3b)
  async view(v) { await switchView(v); return (scan ?? pdf)?.view === v },
  state() {
    const loc = view?.lastLocation
    return { book: document.querySelector('#title')?.textContent || '', open: !!view, page: pageNow() + 1,
             pages: view?.book?.sections?.length || 0, fraction: loc?.fraction ?? 0, fullscreen: full, bare: document.body.classList.contains('bare'), mode, mode_log: modeLog, presses: pressLog, prepare: prepState(), ...doorState() }
  },
  // v44: the open page as it is read, one entry per paragraph (tests: the reading order without looking at the screen)
  text() {
    const c = view?.renderer?.getContents?.()?.[0]
    return c ? { ok: true, page: (indexOf(c) ?? pageNow()) + 1, text: (c.doc.querySelector('svg.scan') ?? c.doc.body).textContent.split('\n').map(s => s.trim()).filter(Boolean) } : null
  },
  key: () => key,                                                    // the file of the book that is open
  play() { if (!doorState().playing) readGo(); return true },
  pause() { if (doorState().playing) readToggle(); return true },
  next() { view?.next(); return !!view },
  prev() { view?.prev(); return !!view },
  fullscreen(on, ui) { if (!on) { setBare(false); setFull(false) } else if (ui === false) setBare(true); else { setBare(false); setFull(true) } return true },
  mode(m) { return setMode(m === 'read' ? 'book' : m, 'door') },
  goto(n) { if (!view) return false; view.goTo(Math.max(0, (n | 0) - 1)); return true },
  engine(e) { return setEngine(e) },
  engineNow(e) { return switchEngine(e) },
  voice(v) { return setVoice(v) },
  // v48 (ER4): the voices' search window
  voices: voicesState,
  voicesWindow(on) { if (on) setMode('audio', 'door'); voiceWindow(on); return true },
  voicesFilter: filterVoices,
  voiceChoose: chooseVoice,
  voiceRate: rateVoice,
  voicePress: pressStar,
  voiceSample: sampleVoice,
  prepare(on) { return on ? prepStart() : prepStop() },            // v50 (ER2c)
  contents: prepContents,
  speed(v) { return setSpeed(v) },
  stepSpeed(d) { return stepSpeed(d) },
}
