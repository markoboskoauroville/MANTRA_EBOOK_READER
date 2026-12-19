// flatselect.js (v14, R10): ONE flat dropdown for every choice in the reader (rule no-serif-no-glass, Marko 19.12.2026: "Serif
// fonts ... and this glass 3D look. Ban it completely."). The App Audio Mixer's dropdown is the model: the chosen name in the
// kit's sans with a small chevron, no bezel, no system pop-up; the list a flat dark panel, a checkmark on the chosen one.
// The <select> stays in the page, hidden, as the value: code that fills it, reads .value or listens to 'change' is unchanged.
const lists = new Set()
export function closeAll() { for (const l of lists) l.close() }
document.addEventListener('click', closeAll)
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll() })

// a flat list under `anchor`: rows [{label, value, on}] or 'line'; pick(value) when one is clicked
export function flatList(wrap, anchor) {
  const box = document.createElement('div')
  box.className = 'fl-list'; box.dataset.noDrag = ''
  wrap.append(box)
  const me = {
    box,
    open(rows, pick) {
      closeAll()
      box.replaceChildren(...rows.map(r => {
        if (r === 'line') return document.createElement('hr')
        const d = document.createElement('div')
        d.innerHTML = '<b></b><span></span>'
        d.firstChild.textContent = r.on ? '✓' : ''
        d.lastChild.textContent = r.label
        d.onclick = e => { e.stopPropagation(); me.close(); pick(r.value) }
        return d
      }))
      box.classList.remove('up'); box.style.maxHeight = ''; box.classList.add('show'); anchor.classList.add('open')
      // the room it has: inside the Settings card (which scrolls) or the window; below if it fits, else the larger side
      const a = anchor.getBoundingClientRect(), c = anchor.closest('.mp-card')?.getBoundingClientRect()
      const top = Math.max(0, c ? c.top : 0), bottom = Math.min(window.innerHeight, c ? c.bottom : window.innerHeight)
      const below = bottom - a.bottom - 12, above = a.top - top - 12, need = box.scrollHeight
      const up = need > below && above > below
      if (up) box.classList.add('up')
      box.style.maxHeight = Math.max(120, Math.min(window.innerHeight * 0.5, up ? above : below)) + 'px'
      const on = box.querySelector('div b:not(:empty)')?.parentElement          // the chosen row in view, the card not moved
      if (on) box.scrollTop = Math.max(0, on.offsetTop - box.clientHeight / 2)
    },
    close() { box.classList.remove('show'); anchor.classList.remove('open') },
    get shown() { return box.classList.contains('show') },
  }
  lists.add(me)
  return me
}

export function flatSelect(sel) {
  if (!sel || sel.dataset.flat) return
  sel.dataset.flat = '1'
  sel.hidden = true
  const wrap = document.createElement('span'); wrap.className = 'fl-wrap'
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'fl-btn'
  btn.innerHTML = '<span class="fl-name"></span><span class="fl-chev">⌄</span>'
  sel.after(wrap); wrap.append(btn)
  const list = flatList(wrap, btn)
  const label = () => { btn.firstChild.textContent = sel.selectedOptions[0]?.textContent || sel.options[0]?.textContent || '' }
  new MutationObserver(label).observe(sel, { childList: true, subtree: true, attributes: true })
  sel.addEventListener('change', label)
  // code that sets sel.value itself (reader.js puts the OCR language back) repaints the name too
  const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  Object.defineProperty(sel, 'value', { get() { return d.get.call(this) }, set(v) { d.set.call(this, v); label() } })
  btn.onclick = e => {
    e.stopPropagation()
    if (list.shown) return list.close()
    const rows = [...sel.options].map(o => ({ label: o.textContent, value: o.value, on: o.value === sel.value }))
    list.open(rows, v => { sel.value = v; label(); sel.dispatchEvent(new Event('change', { bubbles: true })) })
  }
  label()
  return { btn, label }
}
