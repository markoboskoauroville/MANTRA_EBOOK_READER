// outstrip.js (v9, R9): the output strip in the top bar, upper right (Marko 19.12.2026: "Up there, upper right corner, output
// audio device"). The AAM standard (memory aam-mixer-standard): device + dB volume + mute + meter, remembered by the app,
// -12 dB when new, never the Mac's volume. The sound itself is played by app/Audio.swift on the chosen device.
const native = window.webkit?.messageHandlers?.audio
const $ = s => document.querySelector(s)

function paint(st) {
  if (!st) return
  $('#outDb').value = st.db
  $('#outDbText').textContent = st.db <= -60 ? 'off' : `${st.db > 0 ? '+' : ''}${Math.round(st.db)} dB`
  $('#outMute').classList.toggle('on', !!st.mute)
  $('#outDev').title = 'Sound out: ' + st.device
  $('#outName').textContent = st.device_uid ? st.device : 'Mac default'
  chosen = st.device_uid || ''
}

// v12 (R10): AAM's flat menu in place of the system pop-up: "Mac default", a line, then every device; a checkmark on the one in use
let chosen = '', list = []
async function fill() {
  const r = await native.postMessage({ type: 'devices' })
  list = r.devices
  paint(r.state)
}
function row(name, uid) {
  const d = document.createElement('div')
  d.innerHTML = '<b></b><span></span>'
  d.firstChild.textContent = uid === chosen ? '✓' : ''
  d.lastChild.textContent = name
  d.onclick = async e => { e.stopPropagation(); close(); paint((await native.postMessage({ type: 'device', name: uid })).state) }
  return d
}
function close() { $('#outList').classList.remove('show'); $('#outDev').classList.remove('open') }
async function open() {
  await fill()                                                    // a device plugged in since: listed when the menu opens
  const box = $('#outList')
  box.replaceChildren(row('Mac default', ''), document.createElement('hr'), ...list.map(d => row(d.name, d.uid)))
  box.classList.add('show'); $('#outDev').classList.add('open')
}

export async function startOutStrip() {
  const box = $('#outStrip')
  if (!native || !box) { if (box) box.hidden = true; return }
  box.hidden = false
  await fill()
  $('#outDev').onclick = e => { e.stopPropagation(); $('#outList').classList.contains('show') ? close() : open() }
  document.addEventListener('click', close)
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close() })
  $('#outDb').oninput = async e => paint((await native.postMessage({ type: 'strip', db: +e.target.value })).state)
  $('#outDb').ondblclick = async () => paint((await native.postMessage({ type: 'strip', db: 0 })).state)
  $('#outMute').onclick = async () => paint((await native.postMessage({ type: 'strip', mute: !$('#outMute').classList.contains('on') })).state)
  const bar = $('#outMeter i')
  window.addEventListener('mantra-level', e => {
    const db = 20 * Math.log10(Math.max(1e-6, e.detail))
    const pc = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%'
    bar.style.height = pc
    $('#outHair').style.width = pc                                  // AAM's hairline under the device name
  })
  window.mantraOutRefresh = fill                                   // the API door's /device repaints through this
}
