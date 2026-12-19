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
}

async function fill() {
  const r = await native.postMessage({ type: 'devices' })
  const sel = $('#outDev')
  sel.replaceChildren(new Option('Mac default', ''), ...r.devices.map(d => new Option(d.name, d.uid)))
  sel.value = r.state.device_uid || ''
  paint(r.state)
}

export async function startOutStrip() {
  const box = $('#outStrip')
  if (!native || !box) { if (box) box.hidden = true; return }
  box.hidden = false
  await fill()
  $('#outDev').onfocus = fill                                     // a device plugged in since: listed when the menu opens
  $('#outDev').onchange = async e => paint((await native.postMessage({ type: 'device', name: e.target.value })).state)
  $('#outDb').oninput = async e => paint((await native.postMessage({ type: 'strip', db: +e.target.value })).state)
  $('#outDb').ondblclick = async () => paint((await native.postMessage({ type: 'strip', db: 0 })).state)
  $('#outMute').onclick = async () => paint((await native.postMessage({ type: 'strip', mute: !$('#outMute').classList.contains('on') })).state)
  const bar = $('#outMeter i')
  window.addEventListener('mantra-level', e => {
    const db = 20 * Math.log10(Math.max(1e-6, e.detail))
    bar.style.height = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%'
  })
  window.mantraOutRefresh = fill                                   // the API door's /device repaints through this
}
