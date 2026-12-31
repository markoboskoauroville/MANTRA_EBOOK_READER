// pdfpage.js (v56, EBR56, Marko 29.12.2026: "It doesn't highlight words it reads and also stops after first page"): what a text PDF
// needs to be read aloud. foliate shows it with its fixed-layout renderer, which has no nextSection(), no setStyles(), does not say
// which page a frame holds, draws the text later than it reports the page, and draws it again (a second time over the first) at every
// change of the window. foliate stays unchanged: its sections are wrapped here, before the first page is shown.
const pageOf = new WeakMap(), drawn = new WeakMap(), last = new WeakMap()
export const isFixed = r => !!r && !r.setStyles
export const indexOf = c => c?.index ?? pageOf.get(c?.doc)
export const textReady = doc => drawn.get(doc) ?? Promise.resolve()

// one drawing at a time in a page, none for the same size twice, the old text away before the new one
function draw(onZoom, { doc, scale }, after) {
  if (!doc) return                                          // the book was closed while the window changed: its frame is gone
  const size = scale * devicePixelRatio
  if (last.get(doc) === size) return drawn.get(doc)
  last.set(doc, size)
  const p = textReady(doc).then(async () => {
    if (last.get(doc) !== size) return                      // a newer size waits already
    doc.querySelector('.textLayer')?.replaceChildren(); doc.querySelector('.annotationLayer')?.replaceChildren()
    await onZoom({ doc, scale })
    after?.(doc)
  }).catch(e => console.error('[pdf]', e))
  drawn.set(doc, p)
  return p
}

export function wrapPDF(book, after) {
  for (const sec of book?.sections ?? []) {
    const load = sec.load
    sec.load = async () => {
      const src = await load()
      return src?.onZoom ? { ...src, onZoom: a => draw(src.onZoom, a, after) } : src
    }
    // the text of a page not shown (the next pages' sentences are made ahead): the same page drawn small, out of sight
    sec.textDocument = async () => {
      const { src, onZoom } = await load()
      const f = document.createElement('iframe')
      f.setAttribute('sandbox', 'allow-same-origin allow-scripts')
      f.style.cssText = 'position:fixed;left:-9999px;width:10px;height:10px;visibility:hidden'
      await new Promise(ok => { f.onload = ok; f.src = src; document.body.append(f) })
      try { const doc = f.contentDocument; await onZoom({ doc, scale: .1 }); return new DOMParser().parseFromString(doc.documentElement.outerHTML.replace(/<canvas[^>]*><\/canvas>/g, ''), 'text/html') }
      finally { f.remove() }
    }
  }
}

// the highlight in a page the renderer gives no styles to: a page of real text takes the book's own colours. A PDF's letters are a
// picture under transparent text; there it is boxes of our own (WebKit leaves a ::highlight's old colour standing on transparent
// text), see-through, so the printed letters stay, and placed in percent, so another window size moves them with the page
export function lightPDF(doc, name, r) {
  const text = doc?.querySelector('.textLayer')
  if (!text) return
  const cls = name === 'mantra-word' ? 'hl-word' : 'hl-sent'
  for (const e of doc.querySelectorAll('.' + cls)) e.remove()
  let layer = doc.querySelector('.hl-layer')               // a layer exactly as large as the text's, at every window size and display
  if (!layer) { layer = doc.createElement('div'); layer.className = 'hl-layer'; text.before(layer) }
  layer.style.width = text.style.width; layer.style.height = text.style.height
  const p = text.getBoundingClientRect()
  if (!r || !p.width) return
  for (const b of r.getClientRects()) {
    if (b.width < .5 || b.height < .5) continue
    const e = doc.createElement('div'); e.className = cls
    e.style.cssText = `left:${(b.left - p.left) / p.width * 100}%;top:${(b.top - p.top) / p.height * 100}%;width:${b.width / p.width * 100}%;height:${b.height / p.height * 100}%`
    layer.append(e)
  }
}
export function dressPage(doc, index, css) {
  pageOf.set(doc, index)
  const s = doc.createElement('style')
  s.textContent = doc.querySelector('.textLayer') ? `
  .hl-layer { position: absolute; left: 0; top: 0; pointer-events: none; }
  .hl-sent, .hl-word { position: absolute; }
  .hl-sent { background: rgb(255 217 59 / .4); }
  .hl-word { background: rgb(226 59 78 / .5); outline: .18em solid #e23b4e; z-index: 1; }` : css
  ;(doc.head ?? doc.documentElement).append(s)
}

// ---------- the words as the voice needs them ----------
// Every text node of a PDF page stands alone, with no space at a line's end. The place written in its style (percent of the page) tells
// a new line (a space) from a new paragraph, column or heading (a line break); a hyphen at a line's end joins the word. Letters set
// apart ("D I G I T A L N A") are one word. Replaced letter for letter, so a place in the text stays a place on the page.
// letters set apart: "F E A T U R E", and "T O D A Y : W O R D P R E S S , P H P". pdf.js gives the gap between two words and the
// gap between two letters the same one space, so the words are told by the marks after them and by the page's other words
const SPACED = /^\p{L}(?: [\p{L}\p{N}](?! ?\p{Ll})| [:;,.!?&–-]){2,}$/u
// the words of the book's pages seen so far, and the small ones every page has
const WORDS = new Set('the and for of in on to by at is it an or no we you your our what how why who when with from all not are one two new od do na za iz se je su ne ni li po uz bez kod sve što kako tko kada ako ili što od te ti mi vi on ona to ovo tri dva happens against'.split(' '))
const parts = (w, seen) => {                              // the longest known words that make the whole of it, or nothing
  if (seen.has(w)) return [w.length]
  for (let k = w.length - 2; k >= 2; k--) if (seen.has(w.slice(0, k))) { const rest = parts(w.slice(k), seen); if (rest) return [k, ...rest] }
  return null
}
function closeUp(t) {
  return t.replace(/[\p{L}\p{N}](?: [\p{L}\p{N}])+/gu, run => {
    const cuts = new Set(); let at = 0
    for (const n of parts(run.replaceAll(' ', '').toLowerCase(), WORDS) ?? []) cuts.add(at += n)
    return [...run].map((c, i) => c !== ' ' ? c : cuts.has((i + 1) / 2) ? ' ' : '\u00AD').join('')
  }).replace(/ (?=[:;,.!?])/g, '\u00AD')
}
export function pdfSeams(doc) {
  const page = Number(/height=([\d.]+)/.exec(doc.querySelector('meta[name=viewport]')?.content ?? '')?.[1]) || 842
  for (const e of doc.querySelectorAll('.textLayer span')) if (!SPACED.test(e.textContent)) for (const w of e.textContent.toLowerCase().match(/\p{L}{4,}/gu) ?? []) WORDS.add(w)
  let was = null
  return {
    before(node, str) {                                     // [the text so far, what stands between it and this node]
      const s = node.parentElement?.style, now = { y: parseFloat(s?.top) * page / 100, h: parseFloat(s?.getPropertyValue('--font-height')) }
      const old = was
      if (!(now.h > 0) || isNaN(now.y) || !node.nodeValue.trim()) return [str, '']
      was = now
      if (!old) return [str, '']
      const base = now.y + now.h - old.y - old.h            // baselines, near enough
      if (Math.abs(base) < Math.max(old.h, now.h) * .6) return [str, '']
      if (Math.max(old.h, now.h) / Math.min(old.h, now.h) > 1.12 || base > now.h * 1.8) return [str, '\n']
      if (/\p{L}-$/u.test(str) && /^\p{Ll}/u.test(node.nodeValue)) return [str.slice(0, -1) + '\u00AD', '']
      return [str, ' ']
    },
    text: t => SPACED.test(t) ? closeUp(t) : t,
  }
}
