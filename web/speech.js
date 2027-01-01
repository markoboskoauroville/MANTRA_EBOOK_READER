// speech.js (v3): the book that reads to you. Three engines; the voice and with it its engine is chosen in one search
// window (v48, voicewindow.js) and remembered:
//   live  = Speechify, Beatrice until he chooses another; local = a cloned voice of the Voice Engine on this Mac (127.0.0.1:8837), gwyneth by default;
//   edge  = (v10, R8) Microsoft Edge's neural voices through the same Voice Engine: free, no key, light. Refused -> LOCAL, said.
// The Swift side (app/Speech.swift) makes or finds each sentence (audio + word marks, cached per book); this page cuts the
// section into sentences, plays them one after another, prepares the next ones ahead, and lights the text exactly like
// MA Reader Web: the sentence a yellow band #ffd93b with dark ink, the word being said a red block #e23b4e with white ink,
// whole words (CSS Custom Highlight API: no element is added, so the paginated layout never moves). The page turns by itself
// to the word being read; foliate's relocate then saves the place.
// Word timing (MANTRA_MANIFEST modules/word-timing.md): match by POSITION, never by text; never scale by the speed.
// v4: on a scanned page (scan.js, page view) the same ranges light boxes drawn over the picture instead (scanLight).
import { scanLight } from './scan.js'
import { flatList } from './flatselect.js'
import { initVoiceWindow, voiceRow, countChoice, mark } from './voicewindow.js'
import { sampleText } from './samples.js'
import { initPrepare, prepLook, prepReset } from './prepare.js'
import { isFixed, indexOf, textReady, pdfSeams, lightPDF } from './pdfpage.js'
import { SPEEDS, onScale, label, next } from './speeds.js'

const $ = s => document.querySelector(s)
const native = window.webkit?.messageHandlers?.speech
const ask = m => native ? native.postMessage(m) : Promise.resolve({ ok: false, error: 'Reading aloud works in the app.' })

const BLOCKS = 'p,div,h1,h2,h3,h4,h5,h6,li,blockquote,td,th,dd,dt,figcaption,pre,section,article,tr,caption,header,footer,aside'
const PHONE = !!window.mantraPhone
const MAX = 900                                   // a sentence longer than this is read in parts, cut at a word

let getView = () => null, getBook = () => '', savePlace = () => {}
let prefs = { engine: 'live', voice: 'gwyneth', model: 'pocket', speed: 1, edgeVoice: 'en-US-AvaMultilingualNeural',
              live: { id: 'beatrice_32', model: 'simba-3.2', name: 'Beatrice' } }   // LOCAL = gwyneth (Marko, 19.12.2026)
const ENGINES = { live: 'Speechify', local: 'cloned', edge: 'Edge', ivan: 'Modal' }
// v47 (ER2, Marko 27.12.2026: "I want books to be read by this voice"): a Croatian book has its own choice of engine and
// voice, kept apart from the other books' (prefs.hr); until he chooses another it is the cloned voice ivan on LOCAL.
// The model decides the language (Croatian = omnivoice), so in a Croatian book it is not a choice.
const HR = { engine: 'local', voice: 'ivan', edgeVoice: 'hr-HR-GabrijelaNeural' }
if (PHONE) HR.engine = HR.under = 'live', HR.live = { id: 'bartol', model: 'simba-3.5', name: 'Bartol' }      // Speechify's own Croatian voice
let bookLang = null, others = null                // null = not known yet; others = the other books' choice while hr is in use
const pick = () => ({ engine: st.standIn?.from ?? prefs.engine, voice: prefs.voice, edgeVoice: prefs.edgeVoice, live: prefs.live, ...(prefs.under && { under: prefs.under }), ...(prefs.clone && { clone: prefs.clone }) })
// v48: a clone's model follows the voice's language too, not only the book's
const croatian = () => bookLang === 'hr' || status.engine.langs?.[prefs.voice] === 'hr'
// Speechify's simba-3.2 speaks English only; simba-3.5 (October 2026) speaks 48 languages, Croatian too, when it is told which
const modelOf = (e = prefs.engine) => e === 'live' ? (PHONE && bookLang && !['en', 'other'].includes(bookLang) ? 'simba-3.5' : prefs.live.model) : e === 'ivan' || croatian() ? 'omnivoice' : prefs.model
const savePrefs = () => ask({ type: 'setPrefs', prefs: others ? { ...prefs, hr: pick(), ...others } : { ...prefs, ...pick() } })
function useLang(l) {
  bookLang = l
  if ((l === 'hr') === !!others) return
  const now = pick(); st.standIn = null
  if (l === 'hr') { others = now; Object.assign(prefs, HR, prefs.hr); if (PHONE && prefs.live.id === 'beatrice_32') prefs.live = HR.live } else { prefs.hr = now; Object.assign(prefs, others); others = null }
  paint()
}
// the book says hr, or the text of the page shown is Croatian (a scan and a PDF name no language, some books a wrong one)
export function setBook(langs) {
  bookLang = null
  if ([langs].flat().some(l => /^hr\b/i.test(l?.value ?? l ?? ''))) useLang('hr')
  refresh()                                       // the voices as the engine has them now: a new one appears by itself
}
async function findLang(least) {
  if (bookLang || !st.built) return
  const book = getBook(), text = st.built.str.trim().slice(0, 2000)
  if (text.length < least) return
  const r = await ask({ type: 'language', text })
  if (!bookLang && book === getBook()) useLang(r?.lang || 'other')
}
const voiceOf = e => e === 'ivan' ? prefs.clone || 'ivan' : e === 'edge' ? prefs.edgeVoice : e === 'live' ? prefs.live.id : prefs.voice
let st = { playing: false, sents: [], idx: 0, doc: null, section: -1, token: 0, made: new Map(),
           marks: [], w: -1, raf: 0, turning: false, loaded: false, stepped: false }
let status = { keys: { count: 0 }, engine: { up: false, voices: [] }, edge: { up: false } }
// v9 (R9): the sound is played by the app itself on the output device chosen in the top bar (app/Audio.swift), not by the
// page: a web view's sound cannot be routed. This object keeps the old <audio> calls; its clock is the native player's
// time (30 updates a second), smoothed between updates. In a plain browser (tests) it falls back to <audio>.
const nativeAudio = window.webkit?.messageHandlers?.audio
const audio = nativeAudio ? (() => {
  const a = { file: '', clip: 0, started: false, playing: false, t: 0, at: 0, rate: 1, level: 0, onended: null }
  window.__mantraAudio = {
    tick(t, level, playing, ended, clip) {
      // ER58c: a tick of the clip before, late: its old large time ran the band to the new clip's last sentence for good
      if (clip !== undefined && clip !== a.clip) return
      a.t = t; a.at = performance.now(); a.level = level; a.playing = playing
      if (ended && a.onended) { a.started = false; a.onended() }
      window.dispatchEvent(new CustomEvent('mantra-level', { detail: level }))
    },
  }
  return {
    get currentTime() { return a.playing ? a.t + (performance.now() - a.at) / 1000 * a.rate : a.t },
    set playbackRate(r) { a.rate = r; nativeAudio.postMessage({ type: 'rate', rate: r }) },
    get playbackRate() { return a.rate },
    set onended(f) { a.onended = f },
    load(file, rate, from = 0) { a.clip++; a.file = file; a.rate = rate; a.started = false; a.from = a.t = from; a.at = performance.now() },
    get src() { return a.file },
    async play() {
      if (!a.file) throw new Error('nothing loaded')
      const r = await nativeAudio.postMessage(a.started ? { type: 'resume' } : { type: 'play', file: a.file, clip: a.clip, rate: a.rate, from: a.from })
      if (r && r.ok === false) throw new Error(r.error || 'the sound could not start')
      a.started = true; a.playing = true; a.at = performance.now()
    },
    pause() { a.playing = false; nativeAudio.postMessage({ type: 'pause' }) },
    removeAttribute() { a.file = ''; a.started = false; a.playing = false; a.t = 0; nativeAudio.postMessage({ type: 'stop' }) },
  }
})() : (() => { const x = new Audio(); x.preservesPitch = true; x.load2 = true; return x })()

// ---------- the text of a section, cut into sentences, with a way back to the page (ranges) ----------
function build(doc) {
  const out = { str: '', nodes: [], sents: [] }
  if (!doc?.body) return out
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: n => !n.nodeValue || !n.parentElement || n.parentElement.closest('script,style,noscript,rt,rp')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  const seams = doc.querySelector('.textLayer') ? pdfSeams(doc) : null      // v56: a text PDF's lines and paragraphs
  let last = null, n
  while ((n = walker.nextNode())) {
    const b = n.parentElement.closest(BLOCKS) || doc.body
    if (last && b !== last) out.str += '\n'
    last = b
    if (seams) { const [str, gap] = seams.before(n, out.str); out.str = str + gap }
    out.nodes.push({ node: n, start: out.str.length })
    out.str += seams ? seams.text(n.nodeValue) : n.nodeValue
  }
  const lang = doc.documentElement.lang || 'en'
  const seg = new Intl.Segmenter(lang, { granularity: 'sentence' })
  for (const { segment, index } of seg.segment(out.str)) {
    let s = index, e = index + segment.length
    while (s < e && /\s/.test(out.str[s])) s++
    while (e > s && /\s/.test(out.str[e - 1])) e--
    if (e <= s || !/[\p{L}\p{N}]/u.test(out.str.slice(s, e))) continue
    // a very long "sentence" (a list, a table run together) is read in parts, cut after a word
    while (e - s > MAX) {
      let cut = out.str.lastIndexOf(' ', s + MAX)
      if (cut <= s) cut = s + MAX
      out.sents.push(sentence(out.str, s, cut))
      s = cut; while (s < e && /\s/.test(out.str[s])) s++
    }
    out.sents.push(sentence(out.str, s, e))
  }
  return out
}

// the text the voice gets (soft hyphens out, line breaks as spaces) and a map from its characters back to the section's
// v5 (R6): whitespace runs become ONE space, exactly as the Voice Engine does (' '.join(text.split())) before it counts
// its word offsets: before, a line break with spaces around it shifted every later red word by a letter or more.
function sentence(str, s, e) {
  let text = '', map = []
  for (let i = s; i < e; i++) {
    const c = str[i]
    if (c === '\u00AD') continue
    if (/\s/.test(c)) {
      if (!text.length || text[text.length - 1] === ' ') continue
      text += ' '; map.push(i); continue
    }
    text += c
    map.push(i)
  }
  if (text.endsWith(' ')) { text = text.slice(0, -1); map.pop() }
  map.push(e)
  return { s, e, text, map }
}

function point(nodes, off, isEnd) {
  let lo = 0, hi = nodes.length - 1
  while (lo < hi) {                               // the last node starting at or before off (end: strictly before)
    const mid = (lo + hi + 1) >> 1
    if (isEnd ? nodes[mid].start < off : nodes[mid].start <= off) lo = mid; else hi = mid - 1
  }
  const { node, start } = nodes[lo]
  return [node, Math.max(0, Math.min(node.nodeValue.length, off - start))]
}

function range(off0, off1) {
  const r = st.doc.createRange()
  r.setStart(...point(st.built.nodes, off0, false))
  r.setEnd(...point(st.built.nodes, off1, true))
  return r
}

// ---------- the highlight ----------
function light(name, r) {
  if (st.doc?.body?.classList.contains('scan') && scanLight(st.doc, name, r)) return
  const w = st.doc?.defaultView
  if (!w?.CSS?.highlights) return
  if (isFixed(getView()?.renderer)) lightPDF(st.doc, name, r)        // v56
  if (r) w.CSS.highlights.set(name, new w.Highlight(r)); else w.CSS.highlights.delete(name)
}
function unlight() { light('mantra-sent'); light('mantra-word') }

// v3 leftover 1: WebKit left a dark box where the old sentence band was (same line as the new one). A new sentence repaints
// the whole page: the body's background flips between two colours no eye can tell apart.
let flip = false
function repaint() {
  const b = st.doc?.body
  if (!b || b.classList.contains('scan') || isFixed(getView()?.renderer)) return
  flip = !flip
  b.style.setProperty('background-color', flip ? '#1e1a17' : '#1e1a16', 'important')
}

export const highlightCSS = `
  ::highlight(mantra-sent) { background-color: #ffd93b; color: #10120a; }
  ::highlight(mantra-word) { background-color: #e23b4e; color: #ffffff; }
`

// the page follows the word: when the word is not on the page shown, turn to it
async function follow(r) {
  const view = getView()
  const loc = view?.lastLocation
  if (!loc?.range || loc.range.startContainer.ownerDocument !== st.doc) return
  let where = 0
  try { where = loc.range.comparePoint(r.startContainer, r.startOffset) } catch { return }
  if (where === 0) return
  st.turning = true
  try { await view.renderer.scrollToAnchor(r) } finally { st.turning = false }
}

function onPage(r) {
  if (isFixed(getView()?.renderer)) return shown().some(c => c.doc === st.doc)    // v56: a fixed page is seen whole (Play after a pause began the page again)
  const loc = getView()?.lastLocation
  if (!loc?.range || loc.range.startContainer.ownerDocument !== st.doc) return false
  try { return loc.range.comparePoint(r.endContainer, r.endOffset) >= 0 && loc.range.comparePoint(r.startContainer, r.startOffset) <= 0 } catch { return false }
}

// the reading place is the sentence being read (not the page's first line, which can be half a hyphenated word)
function place(s) {
  try { savePlace(getView().getCFI(st.section, range(s.s, s.s))) } catch {}
}
export const reading = () => st.playing || st.loaded

// v22 (R6): the last 30 things the player did, with the reason of every stop, in the door's /state (events)
const events = []
const ev = (what, more = '') => { events.push(`${new Date().toISOString().slice(11, 23)} ${what} p${st.section + 1} s${st.idx}${more ? ' ' + more : ''}`); if (events.length > 30) events.shift() }

// ---------- the player ----------
const shown = () => getView()?.renderer?.getContents?.() ?? []
// v56: the page asked for (the door, the contents, a place kept), also when it is the right one of two; a page turned: the first of the two
export function want(index) { st.wanted = index }
export const readingPage = () => reading() && shown().some(c => c.doc === st.doc) ? st.section : null
// v56: the PDF page was drawn again (another window size): the same text on new nodes
export function redrawn(doc) {
  if (doc !== st.doc || !st.sents.length) return
  const b = build(doc)
  if (b.str !== st.built.str) {                              // built while its text was still being drawn: taken again
    if (!st.playing) { st.doc = null; return }
    st.built = b; st.sents = b.sents; st.made = new Map(); st.jobs = new Map(); st.gen = (st.gen || 0) + 1; return playAt(Math.min(st.idx, b.sents.length - 1))
  }
  st.built.nodes = b.nodes
  const s = st.sents[st.idx], m = st.marks[st.w]
  if (reading() && s) { light('mantra-sent', range(s.s, s.e)); if (st.loaded && m) light('mantra-word', range(m.a, m.b)) }
}
function current() {
  const view = getView()
  // v51: two PDF pages side by side: the one clicked, else the first with text (the left half can be an empty page)
  const all = view?.renderer?.getContents?.() ?? []
  const c = all.length < 2 ? all[0] : all.find(c => c.doc === st.wanted || indexOf(c) === st.wanted) ?? all.find(c => c.doc?.body?.textContent.trim()) ?? all[0]
  return c ? { doc: c.doc, index: indexOf(c) ?? view.renderer.index } : null       // a PDF's page is not numbered by foliate
}

function prepare() {
  const c = current()
  if (!c) return false
  if (c.doc !== st.doc || (!st.sents.length && isFixed(getView().renderer))) {     // v56: a PDF page's text comes after the page
    // v21 (R6 bug of p. 320): a new page forgets the old page's place AND its clip. Before, st.idx / st.loaded stayed, so
    // Play "resumed" the old page's half-played clip while it lit the new page's sentence of the same number; the real
    // start came only when that clip ended (Play -> sound 3.4-11 s, and a stop/restart when the old clip was already over)
    const had = st.doc
    st.doc = c.doc; st.section = c.index
    st.built = build(c.doc); st.sents = st.built.sents
    st.made = new Map(); st.jobs = new Map(); st.gen = (st.gen || 0) + 1    // v29: queued pre-makes of the old page drop
    st.idx = 0; st.loaded = false; st.stepped = false; st.clipOf = null
    if (had && audio.src) audio.removeAttribute('src')
  }
  return st.sents.length > 0
}

// the first sentence that is still on the page shown (not ended before it)
function firstOnPage() {
  const vis = getView()?.lastLocation?.range
  if (!vis || vis.startContainer.ownerDocument !== st.doc) return 0
  for (let i = 0; i < st.sents.length; i++) {
    const s = st.sents[i], [n, o] = point(st.built.nodes, s.e, true)
    try { if (vis.comparePoint(n, o) >= 0) return i } catch {}
  }
  return 0
}

// v29 (R6): made-ahead sentences wait their turn here, at most PRE_MAX asked at once; one asked for a page that is no
// longer the one read (st.gen changed) is dropped before it starts. Before, every page opened left 6-10 Edge requests
// running, the app allowed 6 at a time to the Voice Engine, and Play's own sentence waited behind them (8.9 s on p. 412,
// nothing at all 16 s after Play on p. 299). The sentence Play needs never waits in this queue (urgent).
const PRE_MAX = 6
let preRunning = 0
const preQueue = []
function preRun(job) {
  if (job.started) return
  job.started = true; job.t0 = performance.now(); preRunning++
  ask(job.req).then(job.resolve, e => job.resolve({ ok: false, error: String(e?.message || e) }))
    .finally(() => { preRunning--; prePump() })
}
function prePump() {
  while (preQueue.length && preRunning < (preQueue[0].req.engine === 'local' ? 1 : PRE_MAX)) {   // v47: LOCAL one at a time
    const j = preQueue.shift()
    if (j.started) continue
    if (j.gen !== null && j.gen !== st.gen) { j.started = true; j.resolve({ ok: false, skipped: true, error: 'left behind' }); continue }
    preRun(j)
  }
}
function preAsk(req, urgent, keep = false) {
  const job = { req, gen: keep ? null : st.gen, started: false }   // keep: the next page's, wanted after the turn
  job.promise = new Promise(r => { job.resolve = r })
  if (urgent) preRun(job); else { preQueue.push(job); prePump() }
  return job
}

function make(i, urgent = false, e = prefs.engine) {
  const key = e + '|' + voiceOf(e) + '|' + modelOf(e) + '|' + i
  const old = st.jobs?.get(key)
  if (urgent && old && !old.started) preRun(old)                   // v29: Play needs it now: out of the queue
  if (st.made.has(key) && urgent) {                                 // a pre-make that was dropped is asked again
    const was = st.made.get(key)
    st.made.set(key, was.then(r => r?.skipped ? ask(old?.req) : r))
  }
  if (!st.made.has(key)) {
    const text = st.sents[i].text
    const req = { type: 'sentence', text, engine: e, voice: voiceOf(e), model: modelOf(e), book: getBook(), ...(PHONE && { lang: bookLang || '' }) }   // v5: text already squeezed
    // LOCAL: one at a time, in reading order (the engine makes one clip at a time anyway; prePump keeps it so). EDGE and
    // LIVE are network calls that wait on the service, so they are asked side by side
    const job = preAsk(req, urgent)
    st.jobs = st.jobs || new Map(); st.jobs.set(key, job)
    const p = job.promise.then(r => {
      // v3 leftover 3: LOCAL slower than the voice (made in more than 70 % of the clip's length): make 6 ahead, not 3
      if (r?.ok && !r.cached && req.engine === 'local') {
        const dur = (r.marks?.length ? r.marks[r.marks.length - 1].t : 0) + 0.6
        if ((performance.now() - job.t0) / 1000 > dur * 0.7) aheadLocal = 6
      }
      return r
    })
    st.made.set(key, p)
  }
  return st.made.get(key)
}

// v43: a failed answer is not kept: the next ask for this sentence goes to the engine again
function forget(i, e = prefs.engine) {
  const key = e + '|' + voiceOf(e) + '|' + modelOf(e) + '|' + i
  st.made.delete(key); st.jobs?.delete(key)
}

let aheadLocal = 3
function ahead(i) {
  if (st.standIn) {                               // v43: LOCAL stands in for one sentence; nothing LOCAL is made ahead
    if (prefs.engine === 'edge') for (let k = 1; k <= 2 && i + k < st.sents.length; k++) make(i + k)   // v47: Edge for the clone: two more, if it stays silent
    return
  }
  if (prefs.engine === 'local') return aheadClone(i)
  if (prefs.engine === 'ivan') return ivanRun()
  // v29: EDGE ahead by length, not by count: about 25 s of speech (400 letters), at most 12 sentences. Edge now takes 6-9 s
  // a clip; 4 short index entries (1.5 s each) were less than that and left 4-6 s silences
  // v45: at 4x the same text is over in a quarter of the time, so more of it is made ahead
  const fast = Math.max(1, Math.ceil(prefs.speed))
  let k = 1
  if (prefs.engine === 'edge') {
    for (let chars = 0; k <= 12 * fast && i + k < st.sents.length && chars < 400 * fast; k++) { make(i + k); chars += st.sents[i + k].text.length }
  } else {
    for (; k <= 2 * fast && i + k < st.sents.length; k++) make(i + k)
  }
  if (i + k >= st.sents.length - 1) warmNext()
}

// v47 (ER2): the clone ivan needs 2 to 4 times the length of the sound, so it can never catch up while it is heard; what is
// made is kept. The queue is always the next CLONE_AHEAD sentences from the place read, in order, across the pages, one
// at a time, and it goes on while the reading is paused. Every new place drops what was still waiting for the old one.
const CLONE_AHEAD = 40
const texts = new Map()                           // book|section -> its sentences
let plan = 0
async function sectionTexts(n) {
  const key = getBook() + '|' + n, s = getView()?.book?.sections?.[n]
  const get = s?.createDocument ?? s?.textDocument        // v56: a PDF's next pages too
  if (!get) return []
  try { if (!texts.has(key)) texts.set(key, build(await get.call(s)).sents.map(x => x.text)) } catch { return [] }
  return texts.get(key)
}
// v50 (ER2c): the cloned voice he chose and its model, null with Edge or Speechify
const cloneNow = () => pick().engine === 'local' ? { voice: prefs.voice, model: croatian() ? 'omnivoice' : prefs.model } : null
async function aheadClone(i) {
  const my = ++plan, book = getBook(), hr = modelOf() === 'omnivoice'
  let left = hr ? CLONE_AHEAD : aheadLocal * Math.max(1, Math.ceil(prefs.speed))
  for (const j of preQueue.splice(0)) {
    if (j.req.engine !== 'local') { preQueue.push(j); continue }
    j.started = true; j.resolve({ ok: false, skipped: true, error: 'left behind' })
    for (const [k, v] of st.jobs) if (v === j) { st.jobs.delete(k); st.made.delete(k) }
  }
  for (let k = i + 1; k < st.sents.length && left > 0; k++, left--) make(k)
  const sections = getView()?.book?.sections || []
  for (let n = st.section + 1; hr && left > 0 && n < sections.length; n++) {
    if (sections[n]?.linear === 'no' || !(sections[n]?.createDocument ?? sections[n]?.textDocument)) continue
    const all = await sectionTexts(n)
    if (my !== plan || prefs.engine !== 'local' || book !== getBook()) return
    const some = all.slice(0, left)
    preMake(some); left -= some.length
  }
}
// ---------- the Croatian voice (56.7; 56.12: his 21 cloned voices on Modal): a graphics card that sleeps until it is asked ----------
// prefs.engine stays 'ivan', prefs.clone is the voice, prefs.under the voice that was reading when he was chosen. The card needs about 3 s
// for a clip and 0.43 s more for each second of sound: a sentence of 4 s comes slower than it is heard, 10 s come faster. So short sentences
// are joined into pieces, always at the same places of a section (a piece made once is found again); the light goes through a piece
// sentence by sentence. Play WAITS for the clone and counts the seconds (Marko's order of 31.12.2026: no other voice in his place without
// a word on the screen). Another voice reads only while he is called in the middle of a reading, when he tapped it, or when the clone cannot come.
const PIECE = 150                                 // letters, about 10 s
const IVAN_AHEAD = 4                              // pieces
const ivan = {
  got: new Set(), asked: new Map(), tries: new Map(), last: -Infinity, at: 0, again: 0, timer: 0, spare: 0, error: '', meanwhile: false,      // error: why he will not come by himself
  get awake() { return performance.now() - this.last < 60000 },            // the card sleeps a minute after its last sentence
}
const ivanKey = t => voiceOf('ivan') + '|' + t
const under = () => {
  if (!PHONE) return status.edge?.up ? 'edge' : status.engine?.up ? 'local' : null       // v57, the Mac: Edge reads what he cannot, as with LOCAL
  const can = { live: status.keys.count > 0, edge: !!status.address, local: !!status.address }
  return [prefs.under, 'live', 'edge'].find(e => can[e]) ?? null
}
const ivanReq = text => ({ type: 'sentence', text, engine: 'ivan', voice: voiceOf('ivan'), model: 'omnivoice', book: getBook(), lang: bookLang && bookLang !== 'other' ? bookLang : 'hr' })
const ivanLine = e => { const n = voiceNow('ivan').name; return `${ivan.error || (ivan.awake ? n + ' is late,' : n + ' is waking up,')} ${voiceNow(e).name} reads on.` }
function pieces(texts) {
  const out = []
  for (let i = 0, j = 0, n = 0; j < texts.length; j++) {
    n += texts[j].length + 1
    const rest = j + 1 === texts.length
    if (n < PIECE && !rest && !(n >= PIECE * .6 && n + texts[j + 1].length > PIECE * 1.7)) continue      // a long sentence is not hung on: the first sound would wait for it
    if (n < PIECE * .6 && out.length) out.at(-1).j = j; else out.push({ i, j })       // a short end belongs to the piece before it
    i = j + 1; n = 0
  }
  return out
}
const joined = (texts, p) => texts.slice(p.i, p.j + 1).join(' ')
function herePieces() {
  if (st.cut?.sents !== st.sents || st.cut.n !== st.sents.length) { const t = st.sents.map(s => s.text); st.cut = { sents: st.sents, n: t.length, all: pieces(t).map(p => ({ ...p, text: joined(t, p) })) } }
  return st.cut.all
}
const inCache = async text => { const r = await ask({ ...ivanReq(text), ready: true }); ivan.got[r?.ok ? 'add' : 'delete'](ivanKey(text)); return !!r?.ok }
// the piece to play from sentence i: the section's own one when i begins it or it is made already; else from i to its end, with the next one if that is short
async function pieceAt(i) {
  const all = herePieces(), k = all.findIndex(p => i <= p.j), c = all[k]
  if (await inCache(c.text)) return { ...c, ready: true }
  if (c.i === i) return c
  const t = st.sents.map(s => s.text); let p = { i, j: c.j }
  if (joined(t, p).length < PIECE * .6 && all[k + 1]) p.j = all[k + 1].j
  p.text = joined(t, p)
  return { ...p, ready: await inCache(p.text) }
}
// a piece asked of him, once however often it is wanted
function askIvan(text) {
  const key = ivanKey(text), from = performance.now()
  if (!ivan.asked.has(key)) ivan.at = performance.now(), ivan.asked.set(key, ask(ivanReq(text)).catch(e => ({ ok: false, error: String(e?.message || e) })).then(r => {
    ivan.asked.delete(key)
    const secs = (performance.now() - from) / 1000; if (secs > 25) ev('Voices on Modal took', secs.toFixed(1) + ' s')      // v58
    if (r?.ok) { ivan.got.add(key); if (!r.cached) { ivan.last = performance.now(); ivan.error = '' } return r }
    ivan.error = r?.why === 'late' ? '' : r?.error || 'Voices on Modal did not answer.'
    if (r?.why === 'refused') ivan.tries.set(key, (ivan.tries.get(key) || 0) + 1)
    ivan.again = performance.now() + ({ late: 1000, refused: 1000 }[r?.why] ?? 20000)
    ev('no clip from Voices on Modal', (r?.error || '').slice(0, 80))
    return r
  }))
  return ivan.asked.get(key)
}
// waited for as long as he is on his way
async function ivanClip(text, my) {
  for (;;) {
    const r = await askIvan(text)
    if (r?.ok || r?.why !== 'late' || my !== st.token) return r
    await new Promise(ok => setTimeout(ok, 1000))
  }
}
// v57 (the phone from 56.15; measured 31.12.2026: 2.2 s of silence after a first piece of 8 s at 1.2x): the card makes the second piece while the first is
// heard, so the first one, made now, begins only as early as the second can be there in time. The clock on the screen goes on meanwhile.
const makes = text => 4.3 + text.length / 14.5 * .43        // seconds for a piece, measured on the T4, half a second to spare
async function ivanLead(r, piece, my) {
  const next = herePieces().find(p => p.i > piece.j)
  if (!r?.ok || r.cached || !next || my !== st.token || ivan.got.has(ivanKey(next.text))) return r
  const wait = makes(next.text) - ((r.marks?.at(-1)?.t ?? 0) + .5) / prefs.speed
  // 56.15: looked at every 0.1 s, for after a cold start the second piece may not be asked for yet
  for (const end = performance.now() + wait * 1000; performance.now() < end && my === st.token && !ivan.error && !ivan.got.has(ivanKey(next.text));) await new Promise(ok => setTimeout(ok, 100))
  return r
}
// 56.15: while another voice reads for him, a piece whose place is read before he can have made it is not asked for: else he stays one step behind to the end
const tooLate = p => ivan.meanwhile && st.playing && st.sents.slice(st.last + 1, p.i).reduce((n, x) => n + x.text.length, 0) / 14.5 / prefs.speed < makes(p.text) * (1 + ivan.asked.size)
async function ivanNext(n) {                      // the next n pieces after what is read or waited for, across the pages
  const busy = st.playing || st.loaded, sections = getView()?.book?.sections || []
  const out = busy ? herePieces().filter(p => p.i > (st.last ?? st.idx) && !tooLate(p)).map(p => p.text) : [(await pieceAt(st.idx)).text, ...herePieces().filter(p => p.i > st.idx).map(p => p.text)]
  for (let k = st.section + 1; out.length < n && k < sections.length; k++) if (sections[k]?.linear !== 'no') { const t = await sectionTexts(k); out.push(...pieces(t).map(p => joined(t, p))) }
  return out.slice(0, n)
}
async function ivanRun() {
  clearTimeout(ivan.timer)
  if (prefs.engine !== 'ivan' || !native || !st.sents.length) return
  const pause = ivan.again - performance.now()
  if (pause > 0) { ivan.timer = setTimeout(ivanRun, pause); return }
  const texts = await ivanNext(IVAN_AHEAD * Math.max(1, Math.ceil(prefs.speed)))
  if (prefs.engine !== 'ivan') return
  for (const t of texts) {
    if (ivan.asked.size >= 2) return              // the card makes one at a time: the second waits there, so nothing is lost between two
    if (ivan.asked.size && performance.now() - ivan.at < 250) { ivan.timer = setTimeout(ivanRun, 250); return }      // never beside each other: the one needed first must come there first
    const key = ivanKey(t)
    if (!ivan.got.has(key) && !ivan.asked.has(key) && !(ivan.tries.get(key) > 1)) askIvan(t).then(ivanRun)
  }
}
// while another voice reads for him it has its next sentence ready too
async function spareFor(i, my) {
  const e = under(); if (!e) return
  if (st.by === 'ivan') {                          // v58: only when his next piece is not there yet
    i = st.last
    if (PHONE) await new Promise(ok => setTimeout(ok, (st.marks.at(-1)?.t ?? 0) / prefs.speed * 500))      // 56.15: looked at in the middle of the clip, for Speechify's letters are paid
    if (my !== st.token) return
    let next = herePieces().find(p => p.i > i)?.text
    if (!next) { const t = await sectionTexts(st.section + 1), p = pieces(t)[0]; next = p && joined(t, p) }      // 56.15: at a chapter's end the next chapter's first piece
    if (!next || await inCache(next) || my !== st.token) return
  }
  if (i + 1 < st.sents.length) make(i + 1, false, e)
  else { const t = (await sectionTexts(st.section + 1))[0]; if (t && my === st.token && prefs.engine === 'ivan') preMake([t], e) }
}
async function chooseIvan() {
  let his = await ask({ type: 'ivan' })
  if (!his?.set) return false                                      // nothing set up: Settings opens at his place
  if (his.voices && !his.voices.length) { say('asking for the list of Voices on Modal…'); his = await ask({ type: 'ivan', check: true }); say(his.voices?.length ? '' : his.why) }
  if (his.voices?.length && !his.voices.includes(voiceOf('ivan'))) prefs.clone = his.voices[0]
  coming = 'ivan'; paint()
  if (!bookLang && getView() && prepare()) await findLang(1)
  if (coming !== 'ivan') return true
  coming = null
  if (st.standIn) { prefs.engine = st.standIn.from; st.standIn = null }
  if (prefs.engine !== 'ivan') { prefs.under = prefs.engine; prefs.engine = 'ivan'; savePrefs(); ev('engine', 'ivan') }
  ivan.again = 0; ivan.tries.clear(); ivan.error = ''; ivan.meanwhile = st.playing && !!under()      // the voice reading now goes on until he is there
  paint()
  if (!st.playing && !st.loaded && getView() && prepare() && !st.stepped) st.idx = firstOnPage()
  if (st.playing && ivan.meanwhile) say(ivanLine(under()))
  ivanRun()
  return true
}

// a sentence of the clone is waited for this long (on a quiet Mac it needs about 0.15 s a letter, 12 s more when the model
// is loaded; on 27.12.2026 at load 160 one took 96 s). After a late one nothing is waited for during 3 minutes: the clone
// reads what it has ready, Edge the rest; then the clone is waited for again.
const patience = text => (40 + text.length * 0.25) * 1000
// v58 (the phone from 56.15; 31.12.2026: one answer of Modal took 33.9 s, 8.3 s of silence): between two clips he is waited for only this long, then the voice
// under him, whose sentence is ready by then (spareFor), reads on. The first sentence after Play keeps its patience: the card may be waking up.
const BETWEEN = 350
const hurried = () => prefs.engine === 'local' && performance.now() < (st.hurry || 0)

// v23 (R6): the next page's first sentences are made while this page is still read (a page turn was 0.2-0.9 s of silence:
// its second sentence was made only after the turn). The next section's text comes from its own document (same HTML as
// the one foliate will show, so the same sentences); the app's cache is keyed by the text, so they are found at the turn.
// EDGE and LIVE only: LOCAL makes one clip at a time and is already behind.
// v31 (R6, strategy 19:05: "the first two sentences of the NEXT page, the PREVIOUS page and the page where he LAST
// STOPPED"): one warm-up for any section, each section warmed once per book + engine + voice. Every made sentence stays
// in the app's cache (keyed by text + voice per book, cleared only by Settings > Clear), so a page read once starts at
// once for ever.
const warmed = new Set()
function preMake(texts, e = prefs.engine) {
  for (const t of texts)
    preAsk({ type: 'sentence', text: t, engine: e, voice: voiceOf(e), model: modelOf(e), book: getBook(), ...(PHONE && { lang: bookLang || '' }) }, false, true)
}
async function warmSection(k, n, what) {
  const sections = getView()?.book?.sections
  if (!sections || prefs.engine === 'local' || !native) return
  const step = what === 'previous' ? -1 : 1
  while (k >= 0 && k < sections.length && sections[k]?.linear === 'no') k += step
  const key = getBook() + '|' + prefs.engine + '|' + voiceOf(prefs.engine) + '|' + k
  if (k < 0 || k >= sections.length || k === st.section || warmed.has(key) || !(sections[k]?.createDocument ?? sections[k]?.textDocument)) return
  warmed.add(key)
  try {
    const sents = build(await (sections[k].createDocument ?? sections[k].textDocument).call(sections[k])).sents
    preMake(sents.slice(0, n).map(x => x.text))
    ev(what + ' page pre-made', `${Math.min(n, sents.length)} sentences of p${k + 1}`)
  } catch (e) { warmed.delete(key); ev(what + ' page not pre-made', e.message || '') }
}
// v23: the next page's first 3 while this page is read (a page turn finds them); v31: the previous page's first 2
function warmNext() { warmSection(st.section + 1, 3, 'next') }
function warmPrev() { warmSection(st.section - 1, 2, 'previous') }
// v31: the sentence where reading last stopped and the one after it, again whenever another page opens (a jump back to
// it starts at once; a cache hit costs nothing)
function warmStopped() {
  const l = st.lastStop
  if (!l || l.book !== getBook() || l.section === st.section || prefs.engine === 'local' || !native) return
  preMake(l.texts)
  ev('last stop pre-made', `p${l.section + 1} s${l.idx}`)
}
function noteStop() {
  const s = st.sents?.[st.idx]
  if (!s || !st.doc) return
  st.lastStop = { book: getBook(), section: st.section, idx: st.idx, texts: st.sents.slice(st.idx, st.idx + 2).map(x => x.text) }
}

// v51: from = a place in the section's text inside sentence i: its clip starts at that word
async function playAt(i, from = -1) {
  const my = ++st.token
  audio.pause()
  cancelAnimationFrame(st.raf)
  if (i >= st.sents.length) return nextSection(my)
  if (i < 0) i = 0
  if (st.standIn && st.standIn.i !== i) { prefs.engine = st.standIn.from; st.standIn = null; paint() }   // v43: the other engine was for one sentence
  st.idx = i; st.loaded = false; st.stepped = false
  const s = st.sents[i]
  light('mantra-word')
  light('mantra-sent')
  repaint()
  light('mantra-sent', range(s.s, s.e))
  await follow(range(s.s, Math.min(s.e, s.s + 1)))
  place(s)
  let by = prefs.engine, piece = null
  if (by === 'ivan') {
    piece = await pieceAt(i)
    if (my !== st.token) return
    if (ivan.meanwhile && piece.ready && piece.i < i) piece = { ...piece, ready: false }                  // he begins at the beginning of a piece
    const whole = herePieces().find(p => i <= p.j), refused = whole.i < i && ivan.tries.has(ivanKey(whole.text))   // v59: a piece he refused is read to its end by the voice under him
    if (!piece.ready && under() && (ivan.meanwhile || ivan.error || refused)) { by = under(); piece = null }
    else if (piece.ready) ivan.meanwhile = false
  }
  st.last = piece ? piece.j : i                   // the last sentence of this clip
  const between = st.clipEnd > (st.asked ?? 0) && performance.now() - st.clipEnd < 10000      // reading on from the clip before, not a new Play
  st.clipEnd = null
  const made = piece ? ivanClip(piece.text, my).then(r => between ? r : ivanLead(r, piece, my)) : make(i, !hurried(), by)      // this sentence first (v29: never queued), then the ones after it
  ahead(i)
  // v5 (R6): an honest clock while the voice is made, never a frozen line
  const t0 = performance.now()
  const wait = setInterval(() => {
    if (my !== st.token) return
    const secs = Math.round((performance.now() - t0) / 1000)
    say(`${edgeNote ? (st.standIn?.from === 'local' ? 'The cloned voice did not answer, so Edge reads. ' : 'Edge was refused, so a local clone reads. ') : ''}making the ${ENGINES[by] || by} voice… ${secs} s`)
    if (piece) {
      const n = voiceNow('ivan').name
      say(ivan.awake ? `making the voice of ${n}… ${secs} s` : `${n} is waking up on the graphics card… ${secs} s`)
      if (secs >= 4 && under()) { const b = document.createElement('a'); b.className = 'mp-link'; b.textContent = `Read with ${voiceNow(under()).name} meanwhile`
        b.onclick = () => { ivan.meanwhile = true; if (st.playing) playAt(st.idx) }; $('#rstatus').append(' ', b) }
    }
    // the local engine can be slow when the Mac is short of memory: offer the voice that is ready now
    if (prefs.engine === 'local' && secs >= 4 && (status.edge?.up || status.keys.count)) {
      const b = document.createElement('a'); b.className = 'mp-link'; const quick = status.edge?.up ? 'edge' : 'live'; b.textContent = { edge: 'Read with Edge now', live: 'Read with Speechify now' }[quick]
      b.onclick = () => { setPref('engine', quick); if (!st.playing) playAt(st.idx) }
      $('#rstatus').append(' ', b)
    }
  }, 1000)
  let r
  // v47: the clone is not waited for without end; the clip it is still making is kept for the next reading
  const spare = prefs.engine === 'local' && !st.standIn && status.edge?.up
  const slowly = piece && !piece.ready && under()       // v57, the phone from 56.15: he is not waited for without end either
  let late = 0
  try {
    r = await (spare || slowly ? Promise.race([made, new Promise(ok => { late = setTimeout(ok, hurried() ? 3000 : slowly && between ? BETWEEN : patience(piece?.text ?? s.text), { ok: false, slow: true, error: 'the cloned voice is too slow' }) })]) : made)
  } finally { clearInterval(wait); clearTimeout(late) }
  if (my !== st.token) return
  if (r?.slow && slowly) { ivan.meanwhile = true; ev('MODAL is late, ' + under() + ' reads on'); return playAt(i) }      // his clip is still made; he comes back at a piece's beginning
  const took = (performance.now() - t0) / 1000
  if (took > 0.3) console.log(`[speech] sentence ${i} ready in ${took.toFixed(2)} s (${prefs.engine}${r?.cached ? ', cache' : ''})`)
  // v10 (R8): EDGE refused (Microsoft changed or refused its service): read on with LOCAL and say so
  // v43 (R6, measured 21.12.2026): one Edge time-out (receive 30 s) switched the SAVED engine to LOCAL, and LOCAL on a
  // Mac with full swap took 40-50 s a sentence: the reading went silent for minutes, even after a restart. Now Edge is
  // asked once more; only a second refusal reads THIS sentence with LOCAL (not saved), and the next one is EDGE again.
  // v47: and the other way: a refused or late sentence of the clone is read by Edge, that sentence only
  if (!r?.ok && spare && !/not running/.test(r?.error || '')) {
    if (r?.slow && !hurried()) st.hurry = performance.now() + 180000
    forget(i); prefs.engine = 'edge'; st.standIn = { i, from: 'local' }; edgeNote = true; paint()
    ev('LOCAL gave no sound, EDGE for one sentence', (r?.error || '').slice(0, 80))
    return playAt(i)
  }
  if (!r?.ok && prefs.engine === 'edge' && !st.standIn && status.engine.up && !/not running/.test(r?.error || '')) {
    forget(i)
    if (st.edgeRetry !== i) { st.edgeRetry = i; ev('edge retry', (r?.error || '').slice(0, 80)); return playAt(i) }
    st.edgeRetry = null; prefs.engine = 'local'; st.standIn = { i, from: 'edge' }; edgeNote = true; paint()
    ev('edge refused twice, LOCAL for one sentence')
    say(`${r?.error || 'Edge did not answer.'} This sentence with a local clone.`)
    return playAt(i)
  }
  if (r?.ok && st.edgeRetry === i) st.edgeRetry = null
  // the clone cannot come: the voice under him reads this sentence and the line says why; that one failed too: he is waited for, when he is on his way
  if (!r?.ok && piece && under()) { by = under(); piece = null; st.last = i; r = await make(i, true, by); if (my !== st.token) return }
  if (!r?.ok && prefs.engine === 'ivan' && !piece) {
    forget(i, by)
    if (!ivan.error) { piece = await pieceAt(i); if (my !== st.token) return; st.last = piece.j; by = 'ivan'; r = await ivanClip(piece.text, my); if (my !== st.token) return }
  }
  if (!r?.ok) return failed(r)
  if (!edgeNote) say(prefs.engine === 'ivan' && !piece ? ivanLine(by) : '')
  edgeNote = false
  const map = piece ? st.sents.slice(piece.i, piece.j + 1).flatMap(x => x.map) : s.map         // a sentence's map ends with its end: the space between two
  st.marks = (r.marks || []).map(m => ({ t: m.t, a: map[Math.min(m.s, map.length - 1)], b: map[Math.min(m.e, map.length - 1)] }))
  if (piece && from < 0 && piece.i < i) from = s.s
  const first = from < 0 ? -1 : st.marks.findIndex(m => m.b > from)
  st.w = first > 0 ? first - 1 : -1
  if (nativeAudio) audio.load(r.file, prefs.speed, first > 0 ? st.marks[first].t : 0)            // v9: the clip's file, played by the app on the chosen device
  else {
    const bytes = Uint8Array.from(atob(r.audio), c => c.charCodeAt(0))
    if (audio.src) URL.revokeObjectURL(audio.src)
    audio.src = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }))
    audio.playbackRate = prefs.speed
  }
  const doc = st.doc
  audio.onended = () => { clipDone(i, my); if ((st.idx === i || piece) && st.doc === doc && st.playing && my === st.token) { ev('clip end'); st.clipEnd = performance.now(); playAt(st.last + 1) } }
  st.loaded = true; st.clipOf = { doc, i }; st.by = by
  if (prefs.engine === 'ivan') spareFor(i, my)
  if (!st.playing) return                       // paused while it was being made: Space plays it
  try { await audio.play() } catch (e) { if (my === st.token) return failed({ error: 'The sound could not start: ' + e.message }) }
  if (st.asked && st.p2s == null) {
    st.p2s = Math.round(performance.now() - st.asked); st.p2sFrom = r.cached ? 'cache' : took < 0.05 ? 'pre-made' : 'made now'
    console.log(`[speech] Play -> sound ${st.p2s} ms (${st.p2sFrom})`)
  }
  ev('sound', `${by}, ${r.cached ? 'cache' : took < 0.05 ? 'pre-made' : 'made ' + took.toFixed(1) + ' s'}${first > 0 ? ', from the word' : ''}`)
  st.clip = { t0: performance.now(), speed: prefs.speed, late: 0 }
  tick(my)
}

// v45: the last whole clip, measured, for the door: its seconds by the wall clock, and how late a word was lit at worst
function clipDone(i, my) {
  const c = st.clip
  if (!c || my !== st.token) return
  st.lastClip = { page: st.section + 1, sentence: i, speed: c.speed, seconds: +((performance.now() - c.t0) / 1000).toFixed(3),
                  words: st.marks.length, lit: st.w + 1, word_late_ms: Math.round(c.late) }
}

// the word whose start the playhead has passed, by position (never by its letters)
function tick(my) {
  if (my !== st.token || !st.playing) return
  const t = audio.currentTime
  let w = st.w
  while (w + 1 < st.marks.length && st.marks[w + 1].t <= t) w++
  if (w !== st.w && w >= 0) {
    st.w = w
    if (st.clip) st.clip.late = Math.max(st.clip.late, (t - st.marks[w].t) / prefs.speed * 1000)
    const m = st.marks[w], r = range(m.a, m.b)
    if (m.a >= st.sents[st.idx].e && st.idx < st.last) {              // the next sentence of the same clip
      while (st.idx < st.last && m.a >= st.sents[st.idx].e) st.idx++
      const s = st.sents[st.idx]
      if (st.clipOf) st.clipOf.i = st.idx
      repaint(); light('mantra-sent', range(s.s, s.e)); place(s)
    }
    light('mantra-word', r)
    follow(r)
  }
  st.raf = requestAnimationFrame(() => tick(my))
}

// v56: a book of fixed pages (every text PDF). Before, its renderer's missing nextSection() was passed over in silence and page 1
// was "the end of the book"
async function nextFixed(my) {
  const r = getView().renderer, all = getView().book.sections
  let n = st.section + 1
  while (all[n]?.linear === 'no') n++
  if (n >= all.length) return stop('The end of the book.')
  const here = () => shown().find(c => c.doc && indexOf(c) === n)
  st.turning = true
  try {
    const beside = here()?.doc.defaultView?.frameElement?.parentElement
    if (!beside) await r.goTo({ index: n })
    else if (beside.style.display === 'none') await r.next()       // a tall window shows one of the two
    if (here()) await textReady(here().doc)
  } finally { st.turning = false }
  if (my !== st.token) return
  if (!here()) return failed({ error: `Page ${n + 1} could not be opened.` })
  light('mantra-sent'); light('mantra-word')
  st.wanted = here().doc; st.doc = null
  const some = prepare()
  ev('next page', some ? '' : 'no text on it')
  playAt(some ? 0 : st.sents.length)
}

async function nextSection(my) {
  const view = getView()
  if (isFixed(view?.renderer) && !view.renderer.nextSection) return nextFixed(my)
  const before = st.section
  st.turning = true
  try { await view?.renderer?.nextSection?.() } finally { st.turning = false }
  if (my !== st.token) return
  const c = current()
  if (!c || c.index === before) return stop('The end of the book.')
  ev('next page')
  st.doc = null
  if (!prepare()) return playAt(st.sents.length)       // an empty section (a picture): on to the next
  playAt(0)
}

let edgeNote = false
function failed(r) {
  ev('FAILED', r?.error || '')
  st.playing = false; paint()
  if (r?.allSpent) say('Every Speechify key is at its limit.', true)
  else say(r?.error || 'The voice did not answer.', false)
}

function stop(msg, why) {
  ev('STOP', why || msg || '')
  if (st.playing) noteStop()
  st.token++
  st.playing = false
  audio.pause()
  cancelAnimationFrame(st.raf)
  light('mantra-word')
  paint()
  if (msg) say(msg)
}

export function toggle() {
  if (sampling) { sampling.resume = true; return endSample() }       // v48: Play while a sample is heard: back to the book
  if (st.playing) {                     // pause: the sentence band stays, softly; Space again goes on from here
    ev('pause'); noteStop(); st.playing = false; st.clip = null; st.waiting = false; audio.pause(); paint(); return
  }
  if (!getView()) return say('Open a book first.')
  st.asked = performance.now(); st.p2s = null; st.p2sFrom = 'resume'           // v19 (R6): Play -> sound, measured here, given to the door
  if (bookLang && prefs.engine === 'live' && !status.keys.count) return say('No Speechify key found. Choose the key file in Settings, or another voice.', true)
  st.playing = true; paint()
  // v24 (R6, the real stop of p. 320): Play while a page is still opening (a scanned page waits for its OCR) read the OLD
  // page, and the new page's load then stopped the reading after one sentence. Now Play waits for that page, says so,
  // and its load does not count as a page turned by hand
  if (navWait) {
    ev('play waits for the page'); say('opening the page…'); st.waiting = true
    navWait.then(() => { if (!st.waiting) return; st.waiting = false; if (st.playing) begin() })
    return
  }
  begin()
}

async function begin() {
  if (isFixed(getView()?.renderer)) { await textReady(current()?.doc); if (!st.playing) return }     // v56
  if (prepare() && !bookLang) { await findLang(1); if (!st.playing) return }
  if (!prepare()) { st.playing = false; paint(); return say('Nothing to read on this page.') }
  const s = st.sents[st.idx]
  // go on where it paused: only the clip made for THIS sentence of THIS page (v21)
  ev('play')
  if (st.loaded && s && st.clipOf?.doc === st.doc && st.clipOf?.i === st.idx && onPage(range(s.s, s.e))) {
    const my = st.token
    audio.play().then(() => { if (st.p2s == null) st.p2s = Math.round(performance.now() - st.asked) }, () => playAt(st.idx))
    tick(my); return
  }
  playAt(st.stepped ? st.idx : firstOnPage())
}

// the app's --read (tests): the engine named, then read from the page shown
export function start(engine) {
  if (engine === 'live' || engine === 'local' || engine === 'edge') setPref('engine', engine)
  if (!st.playing) setTimeout(toggle, 600)
}

// v37: AUDIO mode, a click in the text reads from the word clicked. The sentence it is in is cut at that word (the first
// half stays a sentence of its own, so ⏮ still finds it); what was made for this page is asked again (the app's cache is
// keyed by the text, so nothing already made is made twice)
export function readFrom(doc, x, y) {
  sampling = null; st.wanted = doc
  if (!getView() || !prepare() || doc !== st.doc) return false
  const c = doc.caretRangeFromPoint?.(x, y)
  if (!c || c.startContainer.nodeType !== 3) return false
  const k = st.built.nodes.findIndex(n => n.node === c.startContainer)
  if (k < 0) return false
  const str = st.built.str
  let off = st.built.nodes[k].start + c.startOffset
  while (off > 0 && /[\p{L}\p{N}'’\u00AD-]/u.test(str[off - 1])) off--     // back to the start of the clicked word
  let i = st.sents.findIndex(t => off < t.e)
  if (i < 0) return false
  const t = st.sents[i]
  if (off > t.s) while (off < t.e && /\s/.test(str[off])) off++
  if (prefs.engine === 'ivan') return go(off > t.s && off < t.e ? off : -1)            // his piece, from this word
  if (off > t.s && off < t.e && nativeAudio) {      // v51 (Q95): the sentence is made already: its clip, from this word
    const token = st.token
    const has = e => ask({ type: 'sentence', ready: true, text: t.text, engine: e, voice: voiceOf(e), model: modelOf(e), book: getBook(), ...(PHONE && { lang: bookLang || '' }) })
    has(prefs.engine).catch(() => null).then(r => { if (st.sents[i] === t && st.token === token) go(r?.ok ? off : -1) })
    return true
  }
  return go(-1)

  function go(from) {
  if (off > t.s && from < 0) {
    if (off < t.e) {
      st.sents.splice(i, 1, sentence(str, t.s, off), sentence(str, off, t.e)); i++
      st.made = new Map(); st.jobs = new Map(); st.gen = (st.gen || 0) + 1
    }
  }
  if (prefs.engine === 'live' && !status.keys.count) { say('No Speechify key found. Choose the key file in Settings, or another voice.', true); return true }
  ev('play from the word clicked', JSON.stringify(str.slice(from < 0 ? st.sents[i].s : from, t.e).split(/\s+/).slice(0, 3).join(' ')))
  st.asked = performance.now(); st.p2s = null; st.p2sFrom = 'click'
  st.playing = true; st.waiting = false; paint()
  playAt(i, from)
  return true
  }
}

export function step(d) {
  if (sampling) endSample()
  if (!getView() || !prepare()) return
  const i = Math.max(0, Math.min(st.sents.length - 1, st.idx + d))
  if (st.playing) playAt(i)
  else { st.idx = i; st.stepped = true; st.loaded = false; const s = st.sents[i]; light('mantra-word'); light('mantra-sent', range(s.s, s.e)); follow(range(s.s, s.s + 1)); audio.removeAttribute('src') }
}

// a new book, or the reader moved to another chapter by hand: reading stops
export function reset() {
  sampling = null; prepReset(); ivan.got.clear()
  stop('', 'a new book or view'); unlight(); st.doc = null; st.sents = []; st.idx = 0; st.loaded = false; st.stepped = false; st.made = new Map(); audio.removeAttribute('src')
}
// v18 (R6, strategy 19.12: "cache the first sentences of the page the moment a book or page opens (EDGE is free), so
// Play starts at once"): half a second after the page settles, its first three sentences are made (EDGE only: LIVE costs
// credit, LOCAL would load a Mac that is short of memory). They land in the app's cache; Play then finds them ready.
let warmTimer = 0
// v20: also on the new section's load (relocate can come while the old page is still the one shown), and again a
// second later while the page has no sentences yet (a scanned page still being laid out)
export function warm(tries = 8) {
  clearTimeout(warmTimer)
  warmTimer = setTimeout(async () => {
    if (isFixed(getView()?.renderer)) await textReady(current()?.doc)     // v56
    if (!st.playing && !bookLang && native && getView() && prepare()) await findLang(100)   // v47: before Play, so the footer tells the voice
    if (st.playing || prefs.engine !== 'edge' || !native || !getView()) return
    if (!prepare()) { if (tries > 0) warm(tries - 1); return }
    const i = firstOnPage()
    for (let k = 0; k < 3 && i + k < st.sents.length; k++) make(i + k)
    warmNext()                                    // v24: and the next page's first sentences (a page turn finds them)
    warmPrev(); warmStopped()                     // v31: the previous page's first 2, the last stop's 2
  }, 150)                                         // v24: 150 ms, not 500: Edge needs 2.5 s+ itself, start sooner
}

export function onLoad() {
  if (!st.turning && st.playing && !st.waiting) stop('', 'a page was loaded by hand')
  if (navWait) { navLoaded = true; clearTimeout(navTimer); navTimer = setTimeout(endNav, 1500) }   // relocate ends it sooner
}
export function onRelocate() { if (navLoaded) endNav() }

// v24: a page being opened, from any path (keys, contents, the door, the page bar): every section's load() is watched,
// the wait ends at the relocate after its load (the page is laid out and its place known), or when the load failed
let navWait = null, navDone = null, navLoaded = false, navTimer = 0
function endNav() { clearTimeout(navTimer); navLoaded = false; const d = navDone; navWait = null; navDone = null; d?.() }
export function watchNav(view) {
  for (const sec of view?.book?.sections || []) {
    if (!sec?.load || sec.__watched) continue
    const load = sec.load.bind(sec); sec.__watched = true
    sec.load = (...a) => {
      if (!navWait) navWait = new Promise(r => { navDone = r })
      navLoaded = false
      const p = Promise.resolve(load(...a))
      p.catch(() => endNav())
      return p
    }
  }
}

// ---------- the controls ----------
function say(text, offerLocal) {
  const el = $('#rstatus')
  el.textContent = text || ''
  if (offerLocal && prefs.engine === 'live' && (!PHONE || status.address)) {
    const b = document.createElement('a'); b.className = 'mp-link'; b.textContent = PHONE ? 'Read with Edge' : 'Read with a local clone'
    b.onclick = () => { setPref('engine', PHONE ? 'edge' : 'local'); toggle() }
    el.append(' ', b)
  }
}

function paint() {
  const b = $('#readBtn')
  b.classList.toggle('on', st.playing)
  b.setAttribute('aria-label', st.playing ? 'pause reading' : 'read aloud')
  $('#speedNow').textContent = label(prefs.speed)
  $('#slower').classList.toggle('end', prefs.speed === SPEEDS[0]); $('#faster').classList.toggle('end', prefs.speed === SPEEDS.at(-1))
  $('#voiceName').textContent = voiceNow().name
  if (PHONE) for (const e of document.querySelectorAll('[data-engine]')) e.classList.toggle('chosen', e.dataset.engine === (coming ?? voiceNow().engine))
  if (PHONE) {                                    // Edge is the Croatian one: in a Croatian book its two voices are two buttons
    const two = bookLang === 'hr' && (coming ?? voiceNow().engine) === 'edge'
    document.body.classList.toggle('edge-hr', two)
    for (const e of document.querySelectorAll('[data-edge]')) e.classList.toggle('chosen', e.dataset.edge === prefs.edgeVoice)
  }
  prepLook()
  mark()
  // settings
  const k = status.keys
  $('#keyFile').textContent = k.file || 'no key file chosen'
  $('#keyLine').textContent = k.count ? `${k.count} keys, key ${k.inUse} in use (…${k.last4})` + (k.left < k.count ? `, ${k.count - k.left} at the limit` : '')
    : (k.file ? 'no Speechify key found in this file' : 'no Speechify key found')
  for (const e of document.querySelectorAll('[data-model]')) e.classList.toggle('chosen', e.dataset.model === prefs.model)
  $('#edgeVer').textContent = status.edge?.version ? `edge-tts ${status.edge.version}` + (status.edge.repair ? ` · ${status.edge.repair}` : '') : ''
  $('#cachePath').textContent = status.cache || ''
  $('#cacheSize').textContent = mb(status.cacheBytes || 0)
}
const mb = n => n < 1e6 ? Math.round(n / 1e3) + ' KB' : (n / 1e6).toFixed(1) + ' MB'

function setPref(k, v, quiet) {
  if (k === 'engine' || k === 'voice') st.hurry = 0
  if (k === 'engine') { st.standIn = null; st.edgeRetry = null }   // v43: his own choice ends a one-sentence stand-in
  if (prefs[k] === v) return
  const restart = !quiet && st.playing && (k === 'engine' || k === 'voice' || k === 'model' || (k === 'edgeVoice' && prefs.engine === 'edge'))
  prefs[k] = v
  if (k !== 'speed' && !st.playing && st.loaded) hold()             // v48: paused: Play must not go on with the old voice's clip
  savePrefs()
  if (k === 'speed') { audio.playbackRate = v; st.clip = null; if (st.playing && st.loaded) ahead(st.idx) }   // v45: faster needs more made ahead
  paint()
  if (restart) playAt(st.idx)
}

// v45: the speed, step by step or from the one menu with the whole scale
let speedMenu = null
export function openSpeed() { speedMenu.open(SPEEDS.map(s => ({ label: label(s), value: s, on: s === prefs.speed })), s => setPref('speed', s)) }
export function stepSpeed(d) { setPref('speed', next(prefs.speed, d)); return true }
export function setSpeed(v) { const s = onScale(v); if (s == null) return false; setPref('speed', s); return true }

async function refresh() {
  const s = await ask({ type: 'status' })
  if (s?.keys) status = s
  paint()
}

export function settings(show = true) {
  $('#settings').classList.toggle('show', show)
  if (show) refresh()
}

export async function initSpeech(viewGetter, bookGetter, placeSaver) {
  getView = viewGetter; getBook = bookGetter; savePlace = placeSaver
  $('#readBtn').onclick = toggle
  $('#prevSent').onclick = () => step(-1)
  $('#nextSent').onclick = () => step(1)
  speedMenu = flatList($('#speedWrap'), $('#speedBtn'))
  $('#speedBtn').onclick = e => { e.stopPropagation(); speedMenu.shown ? speedMenu.close() : openSpeed() }
  $('#slower').onclick = () => stepSpeed(-1)
  $('#faster').onclick = () => stepSpeed(1)
  for (const e of document.querySelectorAll('[data-model]')) e.onclick = () => setPref('model', e.dataset.model)
  if (!PHONE) {                                   // v57: Voices on Modal on the Mac (the phone has its own row: android.js)
    $('[data-vw]').insertAdjacentHTML('beforebegin', '<span class="eng" data-vw="ivan">Voices on Modal</span>')
    const row = document.createElement('div'); row.className = 'row'
    row.innerHTML = `<div class="mp-label">Voices on Modal (my cloned voices)</div>
      <div class="line"><input class="mp-input" id="mdAddr" placeholder="https:// address of the voices" autocomplete="off" spellcheck="false"><button class="mp-btn" id="mdUse">Use</button></div>
      <div class="line"><span class="v" id="mdKey"></span><button class="mp-btn" id="mdFile">Choose key file…</button></div><div class="q" id="mdLine"></div>`
    $('#modelRow').before(row)
    const show = m => { if (document.activeElement !== $('#mdAddr')) $('#mdAddr').value = m.address || ''; $('#mdKey').textContent = m.keyFile || 'no key file chosen'
      $('#mdLine').textContent = !m.set ? 'Not used.' : m.why || (m.voices?.length ? `${m.voices.length} voices` : 'The list of voices is not here yet: press Use.') }
    const now = async m => { if (m.type !== 'ivan') $('#mdLine').textContent = 'asking…'; show(await ask(m)) }
    $('#mdUse').onclick = () => now({ type: 'ivanAddress', url: $('#mdAddr').value })
    $('#mdFile').onclick = () => now({ type: 'ivanKeyFile' })
    $('#settingsLink').addEventListener('click', () => now({ type: 'ivan' })); now({ type: 'ivan' })
  }
  initVoiceWindow({ ask, now: voiceNow, choose, sample, sampling: () => sampling })
  initPrepare({ ask, view: getView, book: getBook, clone: cloneNow, texts: sectionTexts, ready: async () => { if (!bookLang && prepare()) await findLang(1) } })
  $('#chooseKey').onclick = async () => { const k = await ask({ type: 'chooseKeyFile' }); if (k) status.keys = k; paint() }
  $('#clearCache').onclick = async () => { prepReset(); ivan.got.clear(); const s = await ask({ type: 'clearCache' }); if (s?.keys) status = s; paint() }
  $('#showCache').onclick = () => ask({ type: 'showCache' })
  $('#settingsLink').onclick = () => settings(true)
  $('#closeSettings').onclick = () => settings(false)
  window.mantraRead = { toggle, settings, step, start }
  const p = await ask({ type: 'getPrefs' })
  if (p?.prefs) prefs = { ...prefs, ...p.prefs }
  if (PHONE) for (const x of [prefs, prefs.hr]) if (x) { delete x.phone; if (x.engine === 'phone') x.engine = 'live' }      // chosen before 56.6, when the phone's own voice was here
  prefs.speed = onScale(prefs.speed) ?? 1
  await refresh()
}

// ---------- v48 (ER4): the voice in use, another one chosen, a voice heard before it is chosen (voicewindow.js) ----------
const title = n => n.split(/[-_ ]+/).map(w => w[0]?.toUpperCase() + w.slice(1)).join(' ')
function voiceNow(e = pick().engine) {            // his choice, also while another engine stands in for one sentence
  const p = { ...pick(), engine: e }, id = p.engine === 'ivan' ? voiceOf('ivan') : p.engine === 'edge' ? p.edgeVoice : p.engine === 'live' ? p.live.id : p.voice
  const name = p.engine === 'live' ? p.live.name : p.engine === 'local' || p.engine === 'ivan' ? title(id)
    : id === 'hr-HR-SreckoNeural' ? 'Srećko' : id.split('-').pop().replace(/Neural$/, '').replace(/([a-z])([A-Z])/g, '$1 $2')
  return { engine: p.engine, id, name, lang: bookLang }
}
// the reading held at its sentence, with nothing of the old voice left to go on with
function hold() {
  const s = st.sents[st.idx]
  if (st.playing || (st.doc && s && onPage(range(s.s, s.e)))) st.stepped = true
  st.token++; st.playing = false; st.waiting = false; st.loaded = false; st.clipOf = null; st.clip = null
  cancelAnimationFrame(st.raf); audio.pause(); audio.removeAttribute('src'); light('mantra-word')
}
function goOn() { st.asked = performance.now(); st.p2s = null; st.playing = true; paint(); begin() }

export async function choose(r) {
  if (!bookLang && getView() && prepare()) await findLang(1)       // the choice belongs to the book's language
  const now = voiceNow(), on = st.playing || !!sampling?.resume
  if (now.engine === r.engine && now.id === r.id && !sampling && !st.standIn) return true
  sampling = null; hold()
  st.hurry = 0; st.standIn = null; st.edgeRetry = null
  prefs.engine = r.engine
  if (r.engine === 'ivan') { if (now.engine !== 'ivan') prefs.under = now.engine; prefs.clone = r.id; ivan.got.clear(); ivan.tries.clear(); ivan.error = ''; ivan.again = 0; ivan.meanwhile = false }
  else if (r.engine === 'edge') prefs.edgeVoice = r.id
  else if (r.engine === 'live') prefs.live = { id: r.id, model: r.model, name: r.name }
  else { prefs.voice = r.id; status.engine.langs = { ...status.engine.langs, [r.id]: r.lang } }
  savePrefs(); paint(); say('')
  ev('voice chosen', r.engine + ' ' + r.id)
  countChoice(r)
  if (on) goOn(); else if (r.engine === 'ivan') ivanRun(); else warm()
  return true
}

let sampling = null                               // { key, resume: the book was being read, sounding }
function endSample() {
  const s = sampling
  sampling = null; audio.pause(); audio.removeAttribute('src')
  if (s?.resume) goOn(); else paint()
}
export async function sample(r) {
  const key = r.engine + '|' + r.id
  if (sampling?.key === key) { endSample(); return true }
  const me = { key, resume: st.playing || !!sampling?.resume, sounding: false }
  if (sampling) audio.pause(); else hold()
  sampling = me; paint(); mark('')
  let a
  if (r.engine === 'live' && r.preview) a = await ask({ type: 'preview', url: r.preview })       // Speechify's own, free
  else {
    const text = sampleText(r.lang), hr = r.engine === 'ivan' || r.engine === 'local' && r.lang === 'hr'      // v55: a clone too; /v1/voices always names a language
    a = await ask({ type: 'sentence', text, engine: r.engine, voice: r.id, model: r.engine === 'live' ? r.model : hr ? 'omnivoice' : prefs.model, book: 'samples', ...(PHONE && { lang: r.lang || 'en' }) })
  }
  if (sampling !== me) return false
  try {
    if (!a?.ok) throw new Error(a?.error || 'no answer')
    if (nativeAudio) { audio.load(a.file, 1); audio.onended = () => { if (sampling === me) endSample() }; await audio.play() }
    if (sampling === me) { me.sounding = true; mark() }
    return true
  } catch (e) { if (sampling === me) { endSample(); mark(`${r.name}: ${e.message}`) } return false }
}

// v9 (R9): for the API door (reader.js window.mantraDoor)
export function doorState() { return { playing: st.playing, engine: prefs.engine, voice: voiceOf(prefs.engine), model: modelOf(), voices: status.engine.voices, language: bookLang, speed: prefs.speed, sentence: st.idx, sample: sampling?.key ?? null, last_clip: st.lastClip ?? null, play_to_sound_ms: st.p2s ?? null, play_from: st.p2sFrom ?? null, events: events.slice(-30) } }
export function setEngine(e) { if (!['live', 'local', 'edge'].includes(e)) return false; setPref('engine', e); return true }
// the phone's engine buttons: the voice in use goes on until the other engine has made the sentence being read, then that
// sentence begins again with the other voice: no silence between them. The choice belongs to the book's language
let coming = null                                 // the engine tapped, not heard yet
export async function switchEngine(e) {
  if (e === 'ivan') return chooseIvan()
  if ((e === 'live' && !status.keys.count) || ((e === 'edge' || e === 'local') && !status.address)) return false
  coming = e; paint()
  if (!bookLang && getView() && prepare()) await findLang(1)
  if (coming !== e) return true
  if (prefs.engine === 'ivan' && st.playing && st.loaded && st.by === e) { prefs.engine = e; savePrefs(); say('') }     // it reads already, under Ivan: it goes on
  if (voiceNow().engine !== e) {
    const asked = new Map(), t0 = performance.now()
    const made = i => { const t = st.sents[i]?.text; if (!t) return null
      if (!asked.has(t)) asked.set(t, ask({ type: 'sentence', text: t, engine: e, voice: voiceOf(e), model: modelOf(e), book: getBook(), lang: bookLang || '' })); return asked.get(t) }
    while (st.playing && !st.standIn && performance.now() - t0 < 12000) {
      const i = st.idx, t = st.sents[i]?.text, now = made(i); made(i + 1)
      if (!now) break
      const r = await now
      if (coming !== e) return true                // another one was tapped meanwhile
      if (!r?.ok || st.sents[st.idx]?.text === t) break       // ready, or its refusal is said by the reading itself
    }
  }
  coming = null; say('')
  if (st.standIn) { prefs.engine = st.standIn.from; st.standIn = null }
  if (prefs.engine !== e) setPref('engine', e)
  paint(); ev('engine', e); return true
}
export function setVoice(v) { if (!v) return false; const e = coming ?? prefs.engine; if (e === 'live' || e === 'ivan') return chooseVoice(e, v); setPref(e === 'edge' ? 'edgeVoice' : 'voice', v); return true }
export async function chooseVoice(e, v) { const r = await voiceRow(e, v); return r ? choose(r) : false }
export async function sampleVoice(e, v) { const r = await voiceRow(e, v); return r ? sample(r) : false }
