// voicewindow.js (v48, ER4, Marko 27.12.2026: "you just put one button, voice, and then search window is opening up, and I
// can filter by engines, by language"): the one place where a voice is chosen, for all engines. The rows come from the app
// (app/Voices.swift) each time the window opens; a click on a row chooses the voice AND its engine, ▶ speaks its sample.
// v49 (ER4b): ten stars of his own on every row (app/Stars.swift keeps them), "N and more", the order by his stars or by
// popularity: how often he chose the voice, then the maker's pick, then as listed. A rating never moves the rows under his hand.
// speech.js gives the hooks: ask, now() {engine, id, name, lang}, choose(row), sample(row), sampling().
import { flatSelect, closeAll } from './flatselect.js'

export const ENGINE = { local: 'Local clone', edge: 'Edge', live: 'Speechify', ivan: 'Voices on Modal' }
const $ = s => document.querySelector(s)
const lists = { ivan: [], local: [], edge: [], live: [] }, notes = {}, busy = new Set()
const want = { search: '', engines: new Set(), language: '', stars: 0, sort: '' }      // no engine on = every engine; language: 'hr', '-' = not set
let his = { stars: {}, chosen: {} }                               // key -> 1 to 10, key -> times chosen
let hooks = null, open = false, trouble = ''

const base = l => (l || '').split('-')[0].toLowerCase()
const names = new Intl.DisplayNames(['en'], { type: 'language' })
const langName = l => { try { return names.of(l) } catch { return l } }
const plain = s => (s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase()
const keyOf = r => r.engine + '|' + r.id
const starsOf = r => his.stars[keyOf(r)] || 0
const all = () => Object.values(lists).flat()

// a voice is found by the beginning of any word of its name
function found(r, words) {
  const own = plain(`${r.name} ${r.id} ${r.label || ''}`).split(/[^\p{L}\p{N}]+/u)
  return words.every(w => own.some(o => o.startsWith(w)))
}
function shown() {
  const words = plain(want.search).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const out = all().filter(r => (!want.engines.size || want.engines.has(r.engine))
    && (!want.language || (base(r.lang) || '-') === want.language) && starsOf(r) >= want.stars && found(r, words))
  if (want.sort === 'stars') out.sort((a, b) => starsOf(b) - starsOf(a))                       // a stable sort: equals stay as listed
  if (want.sort === 'popular') {
    const times = r => his.chosen[keyOf(r)] || 0, pick = r => +r.pick || Infinity
    out.sort((a, b) => times(b) - times(a) || (pick(a) === pick(b) ? 0 : pick(a) - pick(b)))
  }
  const q = words.join(' ')                                         // the name typed in full comes first
  return words.length ? out.map((r, i) => [plain(r.name) === q ? 0 : 1, i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]) : out
}

async function load() {
  took(await hooks.ask({ type: 'stars' }))
  await Promise.all(Object.keys(lists).map(async e => {
    if (busy.has(e)) return
    busy.add(e)
    try {
      const r = await hooks.ask({ type: 'voices', engine: e })
      if (r?.ok) { lists[e] = r.rows; delete notes[e] } else notes[e] = r?.error || `${ENGINE[e]}: no answer`
    } catch (x) { notes[e] = `${ENGINE[e]}: ${x.message || x}` } finally { busy.delete(e) }
    if (open) { languages(); render() }
  }))
}

// the languages the voices of the chosen engines carry, the book's own first
function languages() {
  const count = new Map()
  for (const r of all()) if (!want.engines.size || want.engines.has(r.engine)) { const l = base(r.lang) || '-'; count.set(l, (count.get(l) || 0) + 1) }
  if (want.language && !count.has(want.language)) count.set(want.language, 0)
  const book = hooks.now().lang, none = count.get('-')
  count.delete('-')
  const sel = $('#vwLang'), rest = [...count.keys()].sort((a, b) => (b === book) - (a === book) || langName(a).localeCompare(langName(b)))
  sel.replaceChildren(new Option('All languages', ''), ...rest.map(l => new Option(`${langName(l)} (${count.get(l)})`, l)))
  if (none != null) sel.append(new Option(`Language not set (${none})`, '-'))
  sel.value = want.language
}

function row(r) {
  const d = document.createElement('div'); d.className = 'vw-row'; d.row = r
  d.innerHTML = '<b></b><span class="n"></span><span class="e"></span><span class="l"></span><span class="g"></span><i class="s" title="my stars: a click gives 1 to 10, the same star again takes them away"></i><span class="k"></span><button title="hear one sentence"></button>'
  const [, n, e, l, g, s, , p] = d.children
  n.textContent = r.name; e.textContent = ENGINE[r.engine]; g.textContent = r.gender
  l.textContent = r.lang ? `${langName(base(r.lang))} · ${r.lang}` : 'language not set'
  s.textContent = '★'.repeat(10); paintStars(d)
  s.onmousemove = ev => paintStars(d, starAt(s, ev))
  s.onmouseleave = () => paintStars(d)
  s.onclick = async ev => {
    ev.stopPropagation()
    const n = starAt(s, ev)
    s.saving = rate(r, n === starsOf(r) ? 0 : n)
  }
  d.onclick = () => hooks.choose(r)
  p.onclick = ev => { ev.stopPropagation(); hooks.sample(r) }
  return d
}
// ---------- his stars ----------
function took(a) { if (a?.ok) his = { stars: a.stars, chosen: a.chosen }; return !!a?.ok }
function starAt(el, ev) { const b = el.getBoundingClientRect(); return Math.min(10, Math.max(1, Math.ceil((ev.clientX - b.left) / b.width * 10))) }
function paintStars(d, over) {
  const n = over ?? starsOf(d.row)
  d.querySelector('.s').style.setProperty('--n', n); d.querySelector('.k').textContent = n || ''
}
async function rate(r, n) {
  const a = await hooks.ask({ type: 'rate', key: keyOf(r), stars: n }), ok = took(a)
  for (const d of $('#vwList').children) if (d.row.engine === r.engine && d.row.id === r.id) paintStars(d)
  mark(ok ? '' : a?.error || 'The stars could not be saved.')
  return ok
}
export async function rateVoice(engine, id, n) { const r = await voiceRow(engine, id); return r ? rate(r, n) : false }
/// for the door: a real click in the middle of the n-th star of a row on the page
export async function pressStar(engine, id, n) {
  const s = [...$('#vwList').children].find(d => d.row.engine === engine && d.row.id === id)?.querySelector('.s')
  if (!s) return false
  s.scrollIntoView({ block: 'nearest' })
  const b = s.getBoundingClientRect()
  s.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: b.left + b.width * (n - .5) / 10, clientY: b.top + b.height / 2 }))
  return s.saving
}
export async function countChoice(r) { took(await hooks.ask({ type: 'chosen', key: keyOf(r) })) }

function render() {
  const rows = shown()
  $('#vwList').replaceChildren(...rows.map(row))
  for (const c of document.querySelectorAll('[data-vw]')) c.classList.toggle('chosen', want.engines.has(c.dataset.vw))
  mark()
}
/// the voice in use and the sample being heard, without building the list again
export function mark(problem) {
  if (problem !== undefined) trouble = problem
  if (!open) return
  const now = hooks.now(), s = hooks.sampling()
  for (const d of $('#vwList').children) {
    const on = d.row.engine === now.engine && d.row.id === now.id, mine = s?.key === d.row.engine + '|' + d.row.id
    d.classList.toggle('on', on); d.firstChild.textContent = on ? '✓' : ''
    d.lastChild.textContent = mine ? (s.sounding ? '■' : '…') : '▶'
  }
  const n = $('#vwList').children.length
  $('#vwNote').textContent = [trouble, `${n} of ${all().length} voices`, busy.size ? 'asking ' + [...busy].map(e => ENGINE[e]).join(', ') + '…' : '', ...Object.values(notes)].filter(Boolean).join(' · ')
}

export function voiceWindow(show = true) {
  open = show; trouble = ''; closeAll()
  $('#voiceWin').classList.toggle('show', show)
  if (!show) { document.activeElement?.blur?.(); return true }
  const l = load(); languages(); render(); $('#vwSearch').focus(); $('#vwSearch').select()
  return l.then(() => { if (open) $('#vwList .on')?.scrollIntoView({ block: 'nearest' }); return true })
}
export function filterVoices(f) {
  if ('search' in f) want.search = $('#vwSearch').value = f.search
  if (f.engines) want.engines = new Set(f.engines.filter(e => e in lists))
  if ('language' in f) want.language = f.language
  if ('stars' in f) $('#vwStars').value = want.stars = f.stars
  if ('sort' in f) $('#vwSort').value = want.sort = f.sort
  languages(); render(); $('#vwList').scrollTop = 0
  return true
}
export async function voiceRow(engine, id) {
  if (!(engine in lists)) return null
  const it = () => lists[engine].find(r => r.id === id)
  if (!it()) await load()
  return it() || null
}
/// for the door: what the window shows, read from the rows on the page
export function voicesState() {
  return { ok: true, open, loading: busy.size > 0, button: $('#voiceName').textContent, search: want.search, engines: [...want.engines], language: want.language, stars: want.stars, sort: want.sort,
           languages: [...$('#vwLang').options].map(o => o.value).filter(Boolean), notes: Object.values(notes), total: all().length,
           rows: open ? [...$('#vwList').children].map(d => ({ engine: d.row.engine, voice: d.row.id, name: d.row.name, language: d.row.lang, gender: d.row.gender, stars: starsOf(d.row), pick: +d.row.pick || 0, times_chosen: his.chosen[keyOf(d.row)] || 0, chosen: d.classList.contains('on') })) : [] }
}

export function initVoiceWindow(h) {
  hooks = h
  $('#voiceBtn').onclick = () => voiceWindow(!open)
  $('#vwClose').onclick = () => voiceWindow(false)
  $('#voiceWin').onclick = e => { if (e.target.id === 'voiceWin') voiceWindow(false) }
  $('#vwSearch').oninput = e => filterVoices({ search: e.target.value })
  for (const c of document.querySelectorAll('[data-vw]')) c.onclick = () => {
    const s = new Set(want.engines); s.delete(c.dataset.vw) || s.add(c.dataset.vw); filterVoices({ engines: [...s] })
  }
  $('#vwStars').replaceChildren(new Option('My stars: any', 0), ...Array.from({ length: 10 }, (_, i) => new Option(i === 9 ? 'My stars: 10' : `My stars: ${i + 1} and more`, i + 1)))
  $('#vwSort').replaceChildren(new Option('Order: as listed', ''), new Option('Order: my stars', 'stars'), new Option('Order: popular', 'popular'))
  flatSelect($('#vwStars')); flatSelect($('#vwSort'))
  $('#vwStars').addEventListener('change', e => filterVoices({ stars: +e.target.value }))
  $('#vwSort').addEventListener('change', e => filterVoices({ sort: e.target.value }))
  flatSelect($('#vwLang'))
  $('#vwLang').addEventListener('change', e => filterVoices({ language: e.target.value }))
  // while it is open no key reaches the book: letters go to the search box, Escape closes the menu, then the window
  window.addEventListener('keydown', e => {
    if (!open) return
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); document.querySelector('#voiceWin .fl-list.show') ? closeAll() : voiceWindow(false) }
    else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) $('#vwSearch').focus()
  }, true)
}
