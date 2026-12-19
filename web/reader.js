// Ebook Reader (Mantra): the page. Every format is read by foliate-js (web/foliate, MIT, unchanged).
// Swift (app/Reader.swift) calls window.mantraOpen(url, name, key, lastCfi, fontSize); this page posts
// {type:'open'} and {type:'place', key, cfi, fraction} back through webkit.messageHandlers.mantra.
// In a plain browser (testing) the Open link is a file input and the place is kept in localStorage.
import './foliate/view.js'
import { initSpeech, reading, highlightCSS, toggle as readToggle, step as readStep, reset as readReset, onLoad as readOnLoad, settings } from './speech.js'

const $ = s => document.querySelector(s)
const native = window.webkit?.messageHandlers?.mantra
const post = m => native?.postMessage(m)

let view = null, key = '', fontSize = Number(localStorage.fontSize || 110), saveTimer = 0

const bookCSS = () => `
  html { color-scheme: dark; }
  html, body { background: #1e1a16 !important; color: #e9e0d0 !important; }
  body { font-size: ${fontSize}% !important; }
  p, li, blockquote, dd { line-height: 1.55; text-align: justify; hyphens: auto; -webkit-hyphens: auto; widows: 2; orphans: 2; }
  a:link, a:visited { color: #ffb56b !important; }
  h1, h2, h3, h4, h5, h6, p, span, div, li, td, th, dt, dd, blockquote, em, strong, b, i, small, font { color: inherit !important; background-color: transparent !important; }
  img, svg { max-width: 100%; }
  pre { white-space: pre-wrap !important; }
  ${highlightCSS}
  [align="left"] { text-align: left; } [align="right"] { text-align: right; } [align="center"] { text-align: center; }
`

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

function buildToc(book) {
  const nav = $('#toc'); nav.innerHTML = ''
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
  $('#bar i').style.width = (fraction * 100).toFixed(2) + '%'
  const pct = Math.round(fraction * 100) + '%'
  $('#where').textContent = (tocItem?.label ? tocItem.label.trim().slice(0, 40) + ' · ' : '') + pct
  for (const a of document.querySelectorAll('#toc a')) a.classList.toggle('here', a.dataset.href === tocItem?.href)
  clearTimeout(saveTimer)
  if (reading()) return                      // while reading aloud, the place is the sentence being read (speech.js)
  saveTimer = setTimeout(() => savePlace(cfi), 400)
}

function savePlace(cfi) {
  if (!cfi) return
  if (native) post({ type: 'place', key, cfi })
  else localStorage['place:' + key] = cfi
}

function keys(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.target?.closest?.('select,input')) return
  if (e.key === ' ') { e.preventDefault(); readToggle() }               // v3: Space reads aloud / pauses
  else if (e.key === '[') readStep(-1)
  else if (e.key === ']') readStep(1)
  else if (e.key === 'Escape') settings(false)
  else if (['ArrowLeft', 'PageUp', 'h'].includes(e.key)) view?.goLeft()
  else if (['ArrowRight', 'PageDown', 'l'].includes(e.key)) { e.preventDefault(); view?.goRight() }
}

async function open(file, name, bookKey, lastCfi) {
  $('#err').textContent = ''
  readReset()
  view?.remove()
  view = document.createElement('foliate-view')
  $('#page').append(view)
  key = bookKey || name || ''
  try {
    await view.open(file)
  } catch (e) {
    view.remove(); view = null
    showError(`${name || 'This file'} could not be opened: ${e.message || e}`)
    return
  }
  $('#empty').style.display = 'none'
  const { book } = view
  view.renderer.setAttribute('margin', '48px')
  view.renderer.setAttribute('gap', '7%')
  view.renderer.setAttribute('max-inline-size', '680px')
  view.renderer.setStyles?.(bookCSS())
  view.addEventListener('relocate', relocate)
  if (native) view.addEventListener('external-link', e => { e.preventDefault(); post({ type: 'link', href: e.detail.href_ }) })
  view.addEventListener('load', ({ detail: { doc } }) => { doc.addEventListener('keydown', keys); readOnLoad() })
  const title = lang(book.metadata?.title) || name || 'Untitled'
  const who = people(book.metadata?.author)
  $('#title').innerHTML = ''
  $('#title').append(title)
  if (who) { const s = document.createElement('small'); s.textContent = who; $('#title').append(s) }
  document.title = title
  buildToc(book)
  if (!lastCfi && !native) lastCfi = localStorage['place:' + key]
  await view.init({ lastLocation: lastCfi || null, showTextStart: !lastCfi })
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

$('#openBtn').onclick = askOpen
$('#openLink').onclick = askOpen
$('#tocLink').onclick = () => { $('#toc').classList.toggle('show'); $('#tocLink').classList.toggle('here') }
$('#prev').onclick = () => view?.goLeft()
$('#next').onclick = () => view?.goRight()
$('#smaller').onclick = () => setFont(-10)
$('#bigger').onclick = () => setFont(10)
$('#bar').onclick = e => view?.goToFraction(e.offsetX / e.currentTarget.clientWidth)
document.addEventListener('keydown', keys)
window.mantraFont = setFont
const u = new URLSearchParams(location.search).get('url')
if (u) open(u, decodeURIComponent(u.split('/').pop()), u)
initSpeech(() => view, () => key, savePlace).finally(() => post({ type: 'ready' }))
