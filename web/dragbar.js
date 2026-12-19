// v5: the top bar moves the window (rule: MANTRA_MANIFEST modules/draggable-top-bar.md). The element marked
// data-drag-bar is the bar; every link, button, field or [data-no-drag] inside it stays clickable. Its height and those
// boxes go to the Swift window (app/DragBar.swift) as {type:'dragbar', bar, rects}, again whenever the bar changes.
const native = window.webkit?.messageHandlers?.mantra
const KEEP = 'a, button, input, select, textarea, [data-no-drag], [data-view], .eng'

function send() {
  const bar = document.querySelector('[data-drag-bar]')
  if (!bar || !native) return
  const rects = [...bar.querySelectorAll(KEEP)].map(el => el.getBoundingClientRect())
    .filter(b => b.width > 0 && b.height > 0)
    .map(b => [b.left - 4, b.top - 4, b.width + 8, b.height + 8].map(n => Math.round(n)))
  native.postMessage({ type: 'dragbar', bar: Math.round(bar.getBoundingClientRect().bottom), rects })
}

let t = 0
const soon = () => { clearTimeout(t); t = setTimeout(send, 60) }
function watch() {
  const bar = document.querySelector('[data-drag-bar]')
  if (!bar) return
  new ResizeObserver(soon).observe(bar)
  new MutationObserver(soon).observe(bar, { subtree: true, childList: true, attributes: true, characterData: true })
  window.addEventListener('resize', soon)
  document.fonts?.ready.then(soon)
  send()
}
document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', watch) : watch()
