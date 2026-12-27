// voicewindow.js (v48, ER4, Marko 27.12.2026: "you just put one button, voice, and then search window is opening up, and I
// can filter by engines, by language"): the one place where a voice is chosen, for all engines. The rows come from the app
// (app/Voices.swift) each time the window opens; a click on a row chooses the voice AND its engine, ▶ speaks its sample.
// speech.js gives the hooks: ask, now() {engine, id, name, lang}, choose(row), sample(row), sampling().
import { flatSelect, closeAll } from './flatselect.js'

export const ENGINE = { local: 'Local clone', edge: 'Edge', live: 'Speechify' }
const $ = s => document.querySelector(s)
const lists = { local: [], edge: [], live: [] }, notes = {}, busy = new Set()
const want = { search: '', engines: new Set(), language: '' }      // no engine on = every engine; language: 'hr', '-' = not set
let hooks = null, open = false, trouble = ''

const base = l => (l || '').split('-')[0].toLowerCase()
const names = new Intl.DisplayNames(['en'], { type: 'language' })
const langName = l => { try { return names.of(l) } catch { return l } }
const plain = s => (s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase()
const all = () => [...lists.local, ...lists.edge, ...lists.live]

// a voice is found by the beginning of any word of its name
function found(r, words) {
  const own = plain(`${r.name} ${r.id} ${r.label || ''}`).split(/[^\p{L}\p{N}]+/u)
  return words.every(w => own.some(o => o.startsWith(w)))
}
function shown() {
  const words = plain(want.search).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const out = all().filter(r => (!want.engines.size || want.engines.has(r.engine))
    && (!want.language || (base(r.lang) || '-') === want.language) && found(r, words))
  const q = words.join(' ')                                         // the name typed in full comes first
  return words.length ? out.map((r, i) => [plain(r.name) === q ? 0 : 1, i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]) : out
}

async function load() {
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
  d.innerHTML = '<b></b><span class="n"></span><span class="e"></span><span class="l"></span><span class="g"></span><button title="hear one sentence"></button>'
  const [, n, e, l, g, p] = d.children
  n.textContent = r.name; e.textContent = ENGINE[r.engine]; g.textContent = r.gender
  l.textContent = r.lang ? `${langName(base(r.lang))} · ${r.lang}` : 'language not set'
  d.onclick = () => hooks.choose(r)
  p.onclick = ev => { ev.stopPropagation(); hooks.sample(r) }
  return d
}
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
  return { ok: true, open, loading: busy.size > 0, button: $('#voiceName').textContent, search: want.search, engines: [...want.engines], language: want.language,
           languages: [...$('#vwLang').options].map(o => o.value).filter(Boolean), notes: Object.values(notes), total: all().length,
           rows: open ? [...$('#vwList').children].map(d => ({ engine: d.row.engine, voice: d.row.id, name: d.row.name, language: d.row.lang, gender: d.row.gender, chosen: d.classList.contains('on') })) : [] }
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
