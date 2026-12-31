// pdftext.js (Marko, 30.12.2026: "another feature is text-only view from PDF and reading in text-only view"): a text PDF as flowing text.
// The book foliate made of the PDF gives every page's text with its place and size (pdfpage.js); here it becomes paragraphs and
// headings, one section per page, so page N is the same page in PAGE and in TEXT, and the voice, the font size, the highlight work as
// in an EPUB. Nothing of the page is left out except its number and a header or footer that the pages beside it have too.
import { pdfSeams } from './pdfpage.js'

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const same = t => t.toLowerCase().replace(/[^\p{L}]+/gu, '')
const NUMBER = /^[\s\-–—.|•·()[\]]*(\d{1,4}|[ivxlc]{1,7})[\s\-–—.|•·()[\]]*$/i
const letters = t => (t.match(/\p{L}/gu) ?? []).length

// the paragraphs of a page: { t, h: the letters' height, y: percent from the top, label: the first cell of a table's row }
export function paragraphs(doc) {
  const seams = pdfSeams(doc), out = [], root = doc.querySelector('.textLayer')
  if (!root) return out
  const pageW = Number(/width=([\d.]+)/.exec(doc.querySelector('meta[name=viewport]')?.content ?? '')?.[1]) || 595
  const walk = doc.createTreeWalker(root, 4)
  let str = '', p = null, space = null, n
  const close = label => { if (p) { p.t = str.replace(/\u00AD/g, '').replace(/\s+/g, ' ').trim().replace(/^(\p{Lu}) (\p{Lu}) (?=\p{Lu}{3})/u, '$1$2 '); if (label) p.label = true; if (p.t) out.push(p) } p = null; str = '' }
  while ((n = walk.nextNode())) {
    const s = n.parentElement.style, at = { x: parseFloat(s.left) / 100 * pageW, y: parseFloat(s.top), h: parseFloat(s.getPropertyValue('--font-height')) || 0 }
    const [now, gap] = seams.before(n, str)
    str = now
    const blank = !n.nodeValue.trim()
    if (gap === '\n') close()
    // on the same line, far to the right of the space after the last word: the next cell of a table
    else if (!blank && space && !gap && at.x - space.x > Math.max(at.h, 6) * 1.6 && letters(str) >= 3 && letters(n.nodeValue) >= 3) close(true)
    else str += gap
    if (!blank) p ??= { y: at.y, h: at.h, n: 0 }
    str += seams.text(n.nodeValue)
    if (p && !blank) { p.end = at.y; p.n += n.nodeValue.length }
    space = blank ? at : null
  }
  close()
  return out
}
const inEdge = p => p.y < 9 || p.y > 91
const edgeSet = ps => new Set(ps.filter(inEdge).map(p => same(p.t)).filter(t => t.length >= 4))

function html(ps, near, lang, n) {
  const seen = new Set(near.flatMap(a => [...edgeSet(a)]))
  const keep = ps.filter(p => !(inEdge(p) && (NUMBER.test(p.t) || seen.has(same(p.t)))))
  // the size most of the letters have is the text's; clearly larger ones are headings
  const by = new Map(); for (const p of [...keep, ...near.flat()]) by.set(Math.round(p.h), (by.get(Math.round(p.h)) ?? 0) + p.n)
  const body = [...by].sort((a, b) => b[1] - a[1])[0]?.[0] || 10
  const one = p => {
    const k = p.h / body, short = p.t.length < 160
    const tag = short && k > 1.7 ? 'h2' : short && k > 1.3 && !/[.,;]$/.test(p.t) ? 'h3' : p.label ? 'h4' : 'p'
    return `<${tag}>${esc(p.t)}</${tag}>`
  }
  return `<!DOCTYPE html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${n}</title><style>
  .pg { text-align: center; opacity: .45; font: 600 .7em ui-monospace, monospace; letter-spacing: .2em; margin: 0 0 .8em; } .pg::before { content: attr(data-n); }
  h2 { font-size: 1.45em; line-height: 1.25; margin: .7em 0 .5em; } h3 { font-size: 1.15em; line-height: 1.3; margin: 1em 0 .3em; } h4 { font-size: 1em; margin: 1em 0 .1em; }
  p { margin: 0 0 .75em; } h4 + p { margin-top: 0; } .none { opacity: .5; text-align: center; } .none::before { content: attr(data-t); }</style></head>
  <body><div class="pg" data-n="${n}"></div>${keep.map(one).join('\n') || '<p class="none" data-t="no text on this page"></p>'}</body></html>`
}

/** the book foliate opens in place of the PDF; pdf = the book foliate made of it, its sections wrapped (pdfpage.js wrapPDF) */
export function makeTextBook(pdf) {
  const count = pdf.sections.length, pages = new Map(), urls = new Map(), lang = pdf.metadata?.language || 'en'
  const page = i => {
    if (!pages.has(i)) {                                    // one after the other: pdf.js draws each page once, small, to say where its text is
      const p = (page.last ?? Promise.resolve()).then(() => pdf.sections[i].textDocument()).then(paragraphs)
      page.last = p.catch(() => {}); pages.set(i, p); p.catch(() => pages.delete(i))
    }
    return pages.get(i)
  }
  const near = i => Promise.all([i - 1, i + 1].filter(k => k >= 0 && k < count).map(page))
  const text = async i => html(await page(i), await near(i), lang, i + 1)
  return {
    pdfText: true,
    metadata: pdf.metadata, rendition: { layout: 'reflowable' }, dir: pdf.dir, toc: pdf.toc,
    pageText: async i => (await page(i)).map(p => p.t).join('\n'),
    sections: Array.from({ length: count }, (_, i) => ({
      id: i, linear: 'yes', size: 1000,
      load: async () => { const u = URL.createObjectURL(new Blob([await text(i)], { type: 'text/html' })); urls.set(i, u); return u },
      unload: () => { URL.revokeObjectURL(urls.get(i)); urls.delete(i) },
      createDocument: async () => new DOMParser().parseFromString(await text(i), 'text/html'),
    })),
    resolveHref: async h => ({ index: (await pdf.resolveHref(h)).index, anchor: () => 0 }),
    splitTOCHref: h => pdf.splitTOCHref(h),
    getTOCFragment: d => d.documentElement,
    isExternal: u => pdf.isExternal(u),
    destroy: () => { for (const u of urls.values()) URL.revokeObjectURL(u); pdf.destroy?.() },
  }
}
