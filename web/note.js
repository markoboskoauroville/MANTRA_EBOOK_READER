// note.js (56.10, Marko 31.12.2026: "compatible with MD, Markdown. So when I paste Markdown, I get formatted text without Markdown symbols").
// A note is kept as Markdown and seen as formatted text: toHTML() for the eyes, toMarkdown() back from what he edited, plain() for the text
// file, makeNote() the book the reader opens. What he types himself stays as typed: a symbol of his own is written down with a backslash.
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/, HEAD = /^\s{0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/, FENCE = /^\s{0,3}(`{3,}|~{3,})/, QUOTE = /^\s{0,3}>\s?/
const ITEM = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(\S.*)$/, RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/
const indent = s => s.replace(/\t/g, '    ').length

export const looksMarkdown = t => /(^|\n)\s{0,3}(#{1,6}\s+\S|[-*+]\s+\S|\d{1,9}[.)]\s+\S|>\s|```|~~~)|\*\*\S|(^|\s)__\S|`\S|\]\(\S|(^|\n)\s*\|.*\|/.test(t)

function inline(s) {
  const held = [], hold = h => `\uE000${held.push(h) - 1}\uE001`
  s = s.replace(/[\uE000\uE001]/g, '')
    .replace(/\\([!-\/:-@[-`{-~])|(`+)(.+?)\2(?!`)/g, (_, c, q, code) => hold(c ? esc(c) : `<code>${esc(code.trim() || code)}</code>`))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^[\]]+)\]\((\S+?)(?:\s+"[^"]*")?\)/g, (_, t, u) => /^(https?:|mailto:)/i.test(u) ? hold(`<a href="${esc(u)}">`) + t + hold('</a>') : t)
    .replace(/<((?:https?:|mailto:)[^\s<>]+)>/gi, (_, u) => hold(`<a href="${esc(u)}">${esc(u)}</a>`))
    .replace(/<br\s*\/?>/gi, () => hold('<br>'))
    .replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" })[n])
  s = esc(s)
    .replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*(?!\*)/g, '<b><i>$1</i></b>')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)/g, '<b>$1</b>')
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '<b>$1</b>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<s>$1</s>')
    .replace(/(?<!\*)\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, '<i>$1</i>')
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)(.+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, '<i>$1</i>')
  return s.replace(/\uE000(\d+)\uE001/g, (_, n) => held[n])
}

// a line is a paragraph, except in a text broken by hand into even lines (a mail, a PDF): there a blank line ends it
function lines(l) {
  l = l.map(s => s.trim())
  const even = l.slice(0, -1).filter(s => s.length >= 45 && s.length <= 100 && !/[.!?:;…”"]$/.test(s)).length
  if (l.length < 3 || even * 10 < (l.length - 1) * 6) return l
  return [l.reduce((a, b) => /\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b) ? a.slice(0, -1) + b : a + ' ' + b)]
}

function list(items) {
  let out = '', i = 0
  while (i < items.length) {
    const one = items[i], tag = one.n == null ? 'ul' : 'ol'
    out += tag === 'ol' && one.n !== 1 ? `<ol start="${one.n}">` : `<${tag}>`
    while (i < items.length && (items[i].n == null) === (tag === 'ul')) {
      const it = items[i++], kids = []
      while (i < items.length && items[i].in >= it.in + 2) kids.push(items[i++])
      out += `<li>${inline(it.t.replace(/^\[([ xX])\]\s+/, (_, x) => x === ' ' ? '☐ ' : '☑ '))}${kids.length ? list(kids) : ''}</li>`
    }
    out += `</${tag}>`
  }
  return out
}

export function toHTML(md) {
  const L = String(md ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').split('\n'), out = []
  const starts = i => HEAD.test(L[i]) || HR.test(L[i]) || FENCE.test(L[i]) || QUOTE.test(L[i]) || ITEM.test(L[i]) || (L[i].includes('|') && RULE.test(L[i + 1] ?? ''))
  for (let i = 0; i < L.length;) {
    let m
    if (!L[i].trim()) { i++; continue }
    if ((m = FENCE.exec(L[i]))) {
      const code = [], end = new RegExp(`^\\s{0,3}${m[1][0]}{${m[1].length},}\\s*$`); i++
      while (i < L.length && !end.test(L[i])) code.push(L[i++])
      i++; out.push(`<pre>${esc(code.join('\n'))}</pre>`); continue
    }
    if ((m = HEAD.exec(L[i]))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue }
    if (HR.test(L[i])) { out.push('<hr>'); i++; continue }
    if (QUOTE.test(L[i])) { const q = []; while (i < L.length && QUOTE.test(L[i])) q.push(L[i++].replace(QUOTE, '')); out.push(`<blockquote>${toHTML(q.join('\n'))}</blockquote>`); continue }
    if (ITEM.test(L[i])) {
      const items = []
      for (; i < L.length; i++) {
        if ((m = ITEM.exec(L[i])) && !HR.test(L[i])) items.push({ in: indent(m[1]), n: /\d/.test(m[2]) ? parseInt(m[2]) : null, t: m[3] })
        else if (!L[i].trim()) { let k = i; while (k < L.length && !L[k].trim()) k++; if (k >= L.length || !(ITEM.test(L[k]) && !HR.test(L[k])) && !/^\s{2,}\S/.test(L[k])) break }
        else if (/^\s+\S/.test(L[i]) || !starts(i) && L[i - 1].trim()) items.at(-1).t += ' ' + L[i].trim()
        else break
      }
      out.push(list(items)); continue
    }
    if (L[i].includes('|') && RULE.test(L[i + 1] ?? '')) {              // a table is read row by row
      const row = s => s.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim()).filter(Boolean)
      out.push(`<p><b>${row(L[i]).map(inline).join(' · ')}</b></p>`); i += 2
      while (i < L.length && L[i].includes('|')) out.push(`<p>${row(L[i++]).map(inline).join(' · ')}</p>`)
      continue
    }
    const p = [L[i++]]
    if (/^\s{0,3}(=+|-{2,})\s*$/.test(L[i] ?? '')) { out.push(`<h${L[i].includes('=') ? 1 : 2}>${inline(p[0].trim())}</h${L[i].includes('=') ? 1 : 2}>`); i++; continue }
    while (i < L.length && L[i].trim() && !starts(i)) p.push(L[i++])
    for (const t of lines(p)) out.push(`<p>${inline(t)}</p>`)
  }
  return out.join('')
}

// ---------- back from what is seen ----------
const BLOCK = /^(address|article|aside|blockquote|body|center|dd|div|dl|dt|figure|figcaption|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|thead|tfoot|tr|td|th|ul)$/, SKIP = /^(script|style|head|title|meta|link|noscript|template|button|svg|img|input|select|textarea)$/
const own = t => t.replace(/[\uE000\uE001]/g, '').replace(/[\\`*_~[\]<]/g, '\\$&').replace(/&(?=(amp|lt|gt|quot|nbsp|#39);)/g, '\\&')
const start = t => t.replace(/^(\d{1,9})([.)])(?=\s)/, '$1\\$2').replace(/^(#{1,6}(?=\s)|[-+•](?=\s)|>|=+$|-{2,}$)/, m => m[0] === '•' ? m : '\\' + m).replace(/\|/g, '\\|')
const wrap = (k, s) => s.split('\n').map(t => { const [, a, b, c] = /^(\s*)([^]*?)(\s*)$/.exec(t); return b ? a + k + b + k + c : t }).join('\n')
const hasBlock = n => [...n.children].some(c => BLOCK.test(c.localName) || hasBlock(c))

function words(n, on = {}) {
  let s = ''
  for (const c of n.childNodes) {
    if (c.nodeType === 3) { const t = c.nodeValue.replace(/[\s\u00A0]+/g, ' '); s += on.raw ? t : own(t); continue }
    if (c.nodeType !== 1 || SKIP.test(c.localName)) continue
    const k = c.localName, w = c.style?.fontWeight || ''
    if (k === 'br') { s += '\n'; continue }
    if (on.raw) { s += words(c, on); continue }
    if (k === 'code') { const t = c.textContent.replace(/\s+/g, ' ').trim(); if (t) { const q = '`'.repeat(1 + Math.max(0, ...(t.match(/`+/g) ?? []).map(x => x.length))); s += q + (/^`|`$/.test(t) ? ` ${t} ` : t) + q } continue }
    const b = !on.b && (/^(b|strong)$/.test(k) ? !/^(normal|[1-5]00)$/.test(w) : /^(bold|[6-9]00)$/.test(w)), i = !on.i && (/^(i|em)$/.test(k) ? c.style.fontStyle !== 'normal' : c.style?.fontStyle === 'italic'), x = !on.x && /^(s|del|strike)$/.test(k)
    let t = words(c, { ...on, b: on.b || b, i: on.i || i, x: on.x || x })
    if (i) t = wrap('_', t)
    if (x) t = wrap('~~', t)
    if (b) t = wrap('**', t)
    const u = k === 'a' && c.getAttribute('href')
    if (u && /^(https?:|mailto:)[^\s()]+$/i.test(u) && t.trim() && !t.includes('\n')) t = `[${t.trim()}](${u})`
    s += t
  }
  return s
}
const parts = s => s.split('\n').map(t => t.replace(/ +/g, ' ').trim()).filter(Boolean)

// plain = no symbols at all, for the text file
function blocks(n, plain, deep = 0) {
  const out = []; let loose = ''
  const say = t => plain ? t : start(t), get = e => words(e, { raw: plain }), flush = () => { out.push(...parts(loose).map(say)); loose = '' }
  for (const c of n.childNodes) {
    const k = c.nodeType === 1 ? c.localName : ''
    if (c.nodeType === 1 && SKIP.test(k)) continue
    if (!k || !BLOCK.test(k) && !hasBlock(c)) { const box = document.createElement('i'); box.append(c.cloneNode(true)); loose += get(plain ? box : Object.assign(document.createElement('span'), { innerHTML: box.innerHTML })); continue }
    flush()
    if (/^h[1-6]$/.test(k)) { const t = parts(get(c)).join(' '); if (t) out.push(plain ? t : '#'.repeat(k[1]) + ' ' + t) }
    else if (k === 'hr') out.push(plain ? '' : '---')
    else if (k === 'pre') { const t = c.textContent.replace(/\n+$/, ''), q = '`'.repeat(Math.max(3, 1 + Math.max(0, ...(t.match(/`+/g) ?? []).map(x => x.length)))); if (t.trim()) out.push(plain ? t : `${q}\n${t}\n${q}`) }
    else if (k === 'blockquote') { const b = blocks(c, plain); if (b.length) out.push(plain ? b.join('\n\n') : b.join('\n\n').split('\n').map(t => ('> ' + t).trimEnd()).join('\n')) }
    else if (k === 'ul' || k === 'ol') { const b = items(c, plain, deep); if (b) out.push(b) }
    else if (k === 'tr') { const t = [...c.children].map(x => parts(get(x)).join(' ')).filter(Boolean).join(' · '); if (t) out.push(say(t)) }
    else if (hasBlock(c)) out.push(...blocks(c, plain, deep))
    else out.push(...parts(get(c)).map(say))
  }
  flush(); return out
}
function items(l, plain, deep) {
  let n = Number(l.getAttribute('start')) || 1; const out = []
  for (const li of l.children) {
    if (/^[uo]l$/.test(li.localName)) { const t = items(li, plain, deep + 1); if (t) out.push(t); continue }
    if (li.localName !== 'li') continue
    const top = document.createElement('div'), kids = []
    for (const c of li.childNodes) if (/^[uo]l$/.test(c.localName ?? '')) kids.push(c); else top.append(c.cloneNode(true), ...(BLOCK.test(c.localName ?? '') ? [' '] : []))
    const t = parts(words(top, { raw: plain })).join(' ')
    if (t) out.push('    '.repeat(deep) + (l.localName === 'ol' ? `${n++}. ` : plain ? '• ' : '- ') + (plain ? t : start(t)))
    for (const k of kids) { const s = items(k, plain, deep + 1); if (s) out.push(s) }
  }
  return out.join('\n')
}
export const toMarkdown = n => blocks(n, false).join('\n\n')
export const plain = n => blocks(n, true).join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
// what was copied: Markdown when it looks like it, else the formatting the other app gave with it
export function pasted(text, html) {
  if (html && !looksMarkdown(text || '')) { const m = toMarkdown(new DOMParser().parseFromString(html, 'text/html').body); if (m.trim()) return m }
  return text || ''
}
export const titleOf = n => { const t = (plain(n).split('\n').find(s => s.trim()) || 'Note').replace(/^\s*(•|\d+\.)\s+/, '').trim(); return (t.length <= 50 ? t : t.slice(0, 50).replace(/\s+\S*$/, '') + '…').replace(/[.:,]$/, '') }

// ---------- the book ----------
const STYLE = 'b{font-weight:700}h1,h2,h3,h4,h5,h6{font-weight:600}h1{font-size:1.5em;line-height:1.25;margin:.6em 0 .5em}h2{font-size:1.28em;line-height:1.3;margin:1em 0 .4em}h3,h4,h5,h6{font-size:1.1em;line-height:1.3;margin:1em 0 .3em}p{margin:0 0 .75em}ul,ol{margin:0 0 .75em;padding-left:1.4em}li{margin:0 0 .35em}blockquote{margin:0 0 .75em;padding-left:.9em;border-left:2px solid #e9853b}pre{white-space:pre-wrap;font-size:.85em}hr{border:0;border-top:1px solid currentColor;opacity:.3;margin:1.2em 0}'
export function makeNote(md) {
  const box = document.createElement('div'); box.innerHTML = toHTML(md)
  const groups = []                                       // a new part at every large heading, and never an endless page
  for (const e of [...box.children]) { if (!groups.length || groups.at(-1).length >= 60 || /^h[12]$/.test(e.localName) && groups.at(-1).some(x => !/^h/.test(x.localName))) groups.push([]); groups.at(-1).push(e) }
  if (!groups.length) groups.push([])
  const page = g => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${g.map(e => e.outerHTML).join('')}</body></html>`, urls = new Map()
  return {
    metadata: { title: titleOf(box) }, rendition: { layout: 'reflowable' },
    toc: groups.map((g, i) => ({ label: g.find(e => /^h[1-3]$/.test(e.localName))?.textContent, href: String(i) })).filter(t => t.label),
    sections: groups.map((g, i) => ({ id: i, linear: 'yes', size: page(g).length,
      load: () => { if (!urls.has(i)) urls.set(i, URL.createObjectURL(new Blob([page(g)], { type: 'text/html' }))); return urls.get(i) },
      unload: () => { URL.revokeObjectURL(urls.get(i)); urls.delete(i) },
      createDocument: async () => new DOMParser().parseFromString(page(g), 'text/html') })),
    resolveHref: h => ({ index: Number(h), anchor: () => 0 }), splitTOCHref: h => [Number(h), null], getTOCFragment: d => d.documentElement,
    isExternal: u => /^\w+:/i.test(u), destroy: () => { for (const u of urls.values()) URL.revokeObjectURL(u) },
  }
}
