// prepare.js (v50, ER2c): 'Prepare this chapter': the button, its line and the marks in the contents. The making itself is
// app/Prepare.swift. A chapter = from its entry in the contents to the next entry that begins in another section of the
// book (a book with no contents: the section shown). Only with a cloned voice: Edge and Speechify are quick enough.
const $ = s => document.querySelector(s)
let io = null                                     // { ask, view, book, clone, texts, ready } from speech.js
let shown = null, job = null, marks = new Set(), jobs = 0, looking = 0, timer = 0, asking = ''
const maps = new WeakMap()                        // book -> [{ label, href, section }]

const keyOf = (c, start) => [io.book(), c.voice, c.model, start].join('|')
const whoOf = c => c.voice + '|' + c.model
const here = () => io.view()?.renderer?.getContents?.()?.[0]?.index ?? -1

async function contents() {
  const b = io.view()?.book
  if (!b) return []
  if (!maps.has(b)) maps.set(b, (async () => {
    const out = [], at = new Map(b.sections.map((s, i) => [s.id, i]))
    const walk = async items => { for (const it of items ?? []) {
      let id; try { id = (await b.splitTOCHref?.(it.href))?.[0] } catch {}
      out.push({ label: (it.label || '').trim(), href: it.href, section: at.get(id) ?? -1 })
      await walk(it.subitems)
    } }
    await walk(b.toc)
    return out
  })())
  return maps.get(b)
}

async function chapterAt(n) {
  const list = await contents(), sections = io.view()?.book?.sections ?? []
  const starts = [...new Set(list.map(t => t.section).filter(s => s >= 0))].sort((a, b) => a - b)
  if (!starts.length) return { start: n, end: n + 1, label: '' }
  const start = starts.filter(s => s <= n).pop() ?? 0
  return { start, end: starts.find(s => s > n) ?? sections.length, label: list.find(t => t.section === start)?.label ?? '' }
}

// the chapter on the page: its sentences, and how many are made already
async function look(force) {
  const c = io.clone(), n = here(), my = ++looking
  if (!c || n < 0) { shown = null; marks = new Set(); return paint() }
  const ch = await chapterAt(n), key = keyOf(c, ch.start)
  if (my !== looking) return
  if (!force && shown?.key === key) return paint()
  const sections = io.view().book.sections, texts = []
  for (let k = ch.start; k < ch.end; k++) {
    if (sections[k]?.linear === 'no' && k !== n) continue
    texts.push(...await io.texts(k))
    if (my !== looking) return
  }
  const r = await io.ask({ type: 'have', texts, voice: c.voice, model: c.model, book: io.book() })
  const p = await io.ask({ type: 'prepared', book: io.book(), who: whoOf(c) })
  if (my !== looking) return
  shown = { ...ch, ...c, key, texts, total: texts.length, done: r?.done ?? 0 }
  marks = new Set(p?.sections ?? [])
  await record(shown)
  paint()
}
async function record(x) {
  const on = x.total > 0 && x.done === x.total
  if (on === marks.has(x.start)) return
  const p = await io.ask({ type: 'prepared', book: io.book(), who: whoOf(x), section: x.start, on })
  marks = new Set(p?.sections ?? [])
}
// a page was turned, a voice chosen: asked often, looked at once things are still
export function prepLook() {
  if (!io) return
  const c = io.clone()
  if (job?.running && (!c || keyOf(c, job.start) !== job.key)) prepStop()    // another voice: what is made is kept
  const now = [io.book(), here(), c?.voice, c?.model].join('|')
  if (now === asking) return
  asking = now; paint(); clearTimeout(timer); timer = setTimeout(look, 300)
}
export function prepReset() { if (job?.running) prepStop(); job = null; shown = null; marks = new Set(); asking = ''; looking++; clearTimeout(timer); if (io) paint() }

export async function prepStart() {
  if (!io?.clone() || job?.running) return !!job?.running
  await io.ready()                                // the book's language decides the model
  await look(true)
  if (!shown?.total || !io.clone()) return false
  if (shown.done === shown.total) return true
  job = { ...shown, id: ++jobs, running: true, waiting: '', error: '', left_s: null }
  paint()
  io.ask({ type: 'prepare', id: job.id, texts: job.texts, voice: job.voice, model: job.model, book: io.book() })
  return true
}
export function prepStop() { if (job) { job.running = false; job.waiting = '' } io.ask({ type: 'prepareStop' }); paint(); return true }

window.mantraPrepare = async m => {
  if (m.id !== job?.id) return
  const stopped = !job.running
  Object.assign(job, m, { left_s: m.left_s ?? null, running: m.running && !stopped })
  if (shown?.key === job.key) shown.done = job.done
  const c = io.clone()
  if (!m.running && c && whoOf(c) === whoOf(job)) await record(job)
  paint()
}

const about = s => s == null ? '' : s < 60 ? ', less than a minute left' : `, about ${Math.round(s / 60)} minute${Math.round(s / 60) === 1 ? '' : 's'} left`
function paint() {
  const run = !!job?.running, x = run ? job : shown
  $('#prep').hidden = !io.clone() || (!run && !shown?.total)
  $('#prep').classList.toggle('run', run)
  const whole = !run && shown?.total > 0 && shown.done === shown.total
  $('#prepBtn').textContent = run ? 'Stop preparing' : whole ? 'Chapter prepared' : 'Prepare this chapter'
  $('#prepBtn').disabled = whole
  const other = run && shown && shown.key !== job.key && job.label ? job.label + ': ' : ''
  const why = { voice: ', waits while the Voice Engine speaks', book: ', waits for the page being read' }[job?.waiting]
  $('#prepLine').textContent = run ? `${other}${x.done} of ${x.total} sentences${why ?? about(x.left_s)}`
    : whole || !x ? '' : (job?.error && job.key === x.key ? `${x.done} of ${x.total}: ${job.error}` : x.done ? `${x.done} of ${x.total} sentences ready` : '')
  $('#prepLine').title = $('#prepLine').textContent
  contents().then(list => {
    const at = new Map(list.map(t => [t.href, t.section]))
    for (const a of document.querySelectorAll('#toc a')) a.classList.toggle('prepared', marks.has(at.get(a.dataset.href)))
  })
}

export function prepState() {
  const run = !!job?.running, x = run ? job : shown
  return { button: !!io?.clone() && !$('#prep').hidden, running: run, done: x?.done ?? 0, total: x?.total ?? 0, left_s: run ? job.left_s : null,
           waiting: run ? job.waiting : '', chapter: x?.label ?? '', error: job?.error ?? '' }
}
export async function prepContents() { return { ok: !!io?.view(), contents: (await contents()).map(t => ({ label: t.label, page: t.section + 1, prepared: marks.has(t.section) })) } }

export function initPrepare(x) {
  io = x
  $('#prepBtn').onclick = () => job?.running ? prepStop() : prepStart()
  paint()
}
