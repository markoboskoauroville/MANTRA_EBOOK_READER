// polyfill.js (v51, ER3): what the vendored pdf.js (web/foliate/vendor, unchanged) calls and the web engine of macOS 15.0 does not
// have. Without these no PDF with a text layer opened. Each is added only where it is missing.
const add = (o, name, value) => { if (o && !(name in o)) Object.defineProperty(o, name, { value, writable: true, configurable: true }) }
for (const C of [Map, WeakMap]) {
  add(C.prototype, 'getOrInsertComputed', function (k, make) { if (!this.has(k)) this.set(k, make(k)); return this.get(k) })
  add(C.prototype, 'getOrInsert', function (k, v) { if (!this.has(k)) this.set(k, v); return this.get(k) })
}
add(Promise, 'try', (f, ...a) => new Promise(ok => ok(f(...a))))
add(Math, 'sumPrecise', list => { let n = 0; for (const x of list) n += x; return n })
add(Uint8Array.prototype, 'toHex', function () { return Array.from(this, b => b.toString(16).padStart(2, '0')).join('') })
add(Uint8Array.prototype, 'toBase64', function () { let s = ''; for (const b of this) s += String.fromCharCode(b); return btoa(s) })
add(Uint8Array, 'fromBase64', s => Uint8Array.from(atob(s), c => c.charCodeAt(0)))
add(globalThis.ReadableStream?.prototype, Symbol.asyncIterator, async function* () {
  const r = this.getReader()
  try { for (;;) { const { done, value } = await r.read(); if (done) return; yield value } } finally { r.releaseLock() }
})
const iter = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()))
const gen = f => function (...a) { return f(this, ...a) }
for (const [name, f] of Object.entries({
  some(it, f) { for (const x of it) if (f(x)) return true; return false },
  every(it, f) { for (const x of it) if (!f(x)) return false; return true },
  find(it, f) { for (const x of it) if (f(x)) return x },
  forEach(it, f) { for (const x of it) f(x) },
  toArray(it) { return [...it] },
  reduce(it, f, ...first) { return [...it].reduce(f, ...first) },
  * map(it, f) { let i = 0; for (const x of it) yield f(x, i++) },
  * filter(it, f) { let i = 0; for (const x of it) if (f(x, i++)) yield x },
  * flatMap(it, f) { let i = 0; for (const x of it) yield* f(x, i++) },
  * take(it, n) { if (n > 0) for (const x of it) { yield x; if (--n <= 0) return } },
  * drop(it, n) { for (const x of it) if (n-- <= 0) yield x },
})) add(iter, name, gen(f))
