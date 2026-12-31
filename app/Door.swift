// Door.swift (v9, R9): the reader's API door. Marko, 19.12.2026: "add API door to the reader."
// JSON over HTTP on 127.0.0.1, port claimed as "ebook-reader" in ~/.config/mantra-ports.json (usually 8974; written also to
// ~/.mantra/ebookreader_api.json). The same calls as the keys and the top bar; the server is copied from Teleprompter's
// app/Api.swift (NWListener), the port from its Ports.swift.
//   GET  /state                 book, page, pages, playing (reading), sounding (a clip audible), events, engine, voice, speed, sentence, device, db, mute, version
//   GET  /devices               the output devices (name, uid, default)
//   POST /open {path}           a book (any kind the reader opens)
//   POST /play, /pause, /next, /prev (a page), /goto {page} (1-based)
//   POST /engine {engine: live|local|edge|modal}, /voice {voice}
//   v48 the voices' search window: POST /voices/window {open}, /voices/filter {search?, engines? [live|local|edge|modal], language?, v49 stars? 0-10 (N and more), sort? ""|stars|popular};
//   GET /voices  the rows it shows now, its filters, the languages offered, the name on the Voice button;
//   POST /voices/choose {engine, voice}, /voices/sample {engine, voice} (again = stop)
//   v49 his stars: POST /voices/rate {engine, voice, stars: 1-10, 0 = none} or {.., press: n} (a click on the page's n-th star);
//   GET /voices/ratings  stars and choices as kept in the file
//   v50 POST /prepare {on: true|false}  every sentence of the chapter shown made with the cloned voice (/state prepare: running,
//   done, total, left_s, waiting); GET /contents  the contents list with its prepared chapters
//   v51 GET /selection {text}; GET /words  the words shown and their boxes in the window; POST /select {from, to, from_n?, to_n?} from
//   word to word | {page: true} the page shown | {none: true}; POST /copy  as Command C; POST /view {view: page|text}  a scanned book
//   v52 the drawer of page pictures: GET /pages  open, current, selected, the cells shown, where the page stands (box);
//   POST /pages/drawer {open}; /pages/select {pages: [1, 3] | all: true | none: true}; /pages/copy  their text, as Command C there
//   v53 a scanned book as a small PDF: POST /export {path, replace?} | {stop: true}; GET /export  running, done, total, before, after, note, picture_pages
//   POST /speed {speed: 0.8 to 4, on the scale of web/speeds.js} or {step: 1 | -1}   (v45)
//   POST /device {name}         output device by name or uid; "" or "default" = the Mac's default
//   POST /strip {db?, mute?}    the output strip's volume (dB, -60 = off) and mute
import Foundation
import Network
import WebKit

final class Door {
    static let shared = Door()
    private(set) var port: UInt16 = 8974
    private var listener: NWListener?
    private let q = DispatchQueue(label: "door")
    weak var reader: Reader?

    func start() {
        port = Ports.claim("ebook-reader", 8974, health: "/state")
        guard listener == nil, let p = NWEndpoint.Port(rawValue: port) else { return }
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: p)
        guard let l = try? NWListener(using: params) else { return }
        l.newConnectionHandler = { [weak self] c in self?.handle(c) }
        l.start(queue: q); listener = l
        let dir = URL(fileURLWithPath: NSHomeDirectory() + "/.mantra")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let info: [String: Any] = ["port": Int(port), "pid": Int(getpid()), "url": "http://127.0.0.1:\(port)"]
        if let d = try? JSONSerialization.data(withJSONObject: info) { try? d.write(to: dir.appendingPathComponent("ebookreader_api.json")) }
    }

    private func handle(_ c: NWConnection) { c.start(queue: q); read(c, Data()) }

    private func read(_ c: NWConnection, _ acc: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, err in
            guard let self else { c.cancel(); return }
            var buf = acc; if let d = data { buf.append(d) }
            if let r = buf.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(decoding: buf[..<r.lowerBound], as: UTF8.self)
                let len = head.components(separatedBy: "\r\n").first(where: { $0.lowercased().hasPrefix("content-length:") })
                    .flatMap { Int($0.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) } ?? 0
                if buf.count - r.upperBound >= len || done || err != nil { self.answer(c, head, Data(buf[r.upperBound...])); return }
            } else if done || err != nil || buf.count > 1_000_000 { c.cancel(); return }
            self.read(c, buf)
        }
    }

    private func answer(_ c: NWConnection, _ head: String, _ body: Data) {
        let first = head.components(separatedBy: "\r\n").first ?? ""
        let parts = first.split(separator: " ")
        let method = parts.first.map(String.init) ?? "GET"
        let target = parts.dropFirst().first.map(String.init) ?? "/"
        let comps = URLComponents(string: "http://x" + target)
        let path = comps?.path ?? "/"
        var args = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        for item in comps?.queryItems ?? [] { args[item.name] = item.value }
        DispatchQueue.main.async {
            self.call(method, path, args) { out in
                let json = (try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])) ?? Data("{}".utf8)
                let h = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(json.count)\r\nConnection: close\r\n\r\n"
                c.send(content: Data(h.utf8) + json, completion: .contentProcessed { _ in c.cancel() })
            }
        }
    }

    /// one of the page's window.mantraDoor calls, its answer as JSON
    private func page(_ js: String, _ done: @escaping (Any?) -> Void) {
        guard let w = reader?.webView else { return done(nil) }
        w.callAsyncJavaScript("return JSON.stringify(await (\(js)))", arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r, let s = v as? String, let d = s.data(using: .utf8) { done(try? JSONSerialization.jsonObject(with: d, options: .fragmentsAllowed)) }
            else { done(nil) }
        }
    }

    private func call(_ method: String, _ path: String, _ a: [String: Any], _ done: @escaping ([String: Any]) -> Void) {
        let au = NativeAudio.shared
        func withState(_ extra: [String: Any] = [:]) {
            page("window.mantraDoor ? window.mantraDoor.state() : null") { s in
                var out = (s as? [String: Any]) ?? ["open": false]
                if let e = out["engine"] as? String { out["engine"] = Door.outside(e) }
                // v23: "playing" is the reader's (reading or not); the native player's own flag is "sounding" (a clip
                // audible now), false for a moment between two sentences. Before, it overwrote "playing" and every
                // gap between clips looked like the reading had stopped (the "stop" seen on p. 320)
                for (k, v) in au.state where k != "t" { out[k == "playing" ? "sounding" : k] = v }
                out["clip_t"] = au.currentTime; out["version"] = VERSION; out["ok"] = extra["ok"] ?? true
                for (k, v) in extra { out[k] = v }
                done(out)
            }
        }
        func pageCall(_ js: String) { page(js) { r in withState(["ok": (r as? Bool) ?? false]) } }
        switch (method, path) {
        case ("GET", "/state"), ("GET", "/status"), ("GET", "/health"): withState()
        case ("GET", "/text"):      // v44: the open page in reading order, one entry per paragraph
            page("window.mantraDoor.text()") { r in done((r as? [String: Any]) ?? ["ok": false, "message": "no page is open"]) }
        case ("GET", "/contents"):  // v50 (ER2c)
            page("window.mantraDoor.contents()") { r in done((r as? [String: Any]) ?? ["ok": false, "message": "no book is open"]) }
        case ("GET", "/words"), ("GET", "/selection"):      // v51 (ER3)
            page("window.mantraDoor.\(path == "/words" ? "words" : "selected")()") { r in done((r as? [String: Any]) ?? ["ok": false, "message": "no page is open"]) }
        case ("POST", "/select"):
            var f: [String: Any] = [:]
            for k in ["from", "to"] { if let v = a[k] as? String { f[k] = v } }
            for k in ["from_n", "to_n"] { if let n = Door.int(a[k]), n > 0 { f[k] = n } }
            for k in ["page", "none"] { if let v = a[k] as? Bool { f[k] = v } }
            guard f["from"] != nil || f["page"] as? Bool == true || f["none"] as? Bool == true, let d = try? JSONSerialization.data(withJSONObject: f), let t = String(data: d, encoding: .utf8)
            else { return done(["ok": false, "message": "from and to (words shown), page: true or none: true"]) }
            page("window.mantraDoor.select(\(t))") { r in done((r as? [String: Any]) ?? ["ok": false, "message": "no page is open"]) }
        case ("POST", "/copy"):
            guard let w = reader?.webView else { return done(["ok": false]) }
            w.copyText { t in done(t.map { ["ok": true, "text": $0] } ?? ["ok": false, "message": "nothing is selected"]) }
        case ("GET", "/pages"):     // v52 (ER3b)
            page("window.mantraDoor.pages()") { r in done((r as? [String: Any]) ?? ["ok": false, "message": "the page is not ready"]) }
        case ("POST", "/pages/drawer"): pageCall("window.mantraDoor.drawer(\((a["open"] as? Bool) ?? true))")
        case ("POST", "/pages/select"):
            var f: [String: Any] = [:]
            if let p = a["pages"] as? [Any] { f["pages"] = p.map { Door.int($0) ?? 0 } }
            for k in ["all", "none"] where a[k] as? Bool == true { f[k] = true }
            guard !f.isEmpty, let d = try? JSONSerialization.data(withJSONObject: f), let t = String(data: d, encoding: .utf8)
            else { return done(["ok": false, "message": "pages: [1, 3], all: true or none: true"]) }
            page("window.mantraDoor.selectPages(\(t))") { r in done((r as? [String: Any]) ?? ["ok": false, "message": "no book is open"]) }
        case ("POST", "/pages/copy"):
            guard let w = reader?.webView else { return done(["ok": false]) }
            if Speech.testCopy { TestHand.hold(done) { end in w.copyPages(end) } } else { w.copyPages(done) }
        case ("POST", "/view"):
            let v = ((a["view"] as? String) ?? "").lowercased()
            guard ["page", "text"].contains(v) else { return done(["ok": false, "message": "view: page or text (a scanned book)"]) }
            pageCall("window.mantraDoor.view(\(Door.js(v)))")
        case ("POST", "/test/mouse") where Speech.testCopy: TestHand.mouse(reader!.webView, a, done)
        case ("POST", "/test/key") where Speech.testCopy: TestHand.key(reader!.webView, (a["key"] as? String) ?? "", put: a["put"] as? String, secs: (a["secs"] as? NSNumber)?.doubleValue ?? 0.5, done)
        case ("POST", "/prepare"): pageCall("window.mantraDoor.prepare(\((a["on"] as? Bool) ?? true))")
        case ("GET", "/export"): done(Export.shared.state)      // v53 (ER5a)
        case ("POST", "/export"):
            if a["stop"] as? Bool == true { Export.shared.stop(); return done(["ok": true]) }
            guard let p = a["path"] as? String, p.lowercased().hasSuffix(".pdf") else { return done(["ok": false, "message": "path of the new .pdf is required"]) }
            let why = Export.shared.start(reader?.scan.book, to: URL(fileURLWithPath: (p as NSString).expandingTildeInPath), replace: a["replace"] as? Bool == true)
            done(why.map { ["ok": false, "message": $0] } ?? Export.shared.state)
        case ("GET", "/devices"): done(["ok": true, "devices": au.devices(), "device": au.deviceName])
        case ("POST", "/open"):
            guard let p = a["path"] as? String, FileManager.default.fileExists(atPath: (p as NSString).expandingTildeInPath)
            else { return done(["ok": false, "message": "path to a book that exists is required"]) }
            reader?.open(URL(fileURLWithPath: (p as NSString).expandingTildeInPath))
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { withState() }
        case ("POST", "/play"): pageCall("window.mantraDoor.play()")
        case ("POST", "/pause"): pageCall("window.mantraDoor.pause()")
        case ("POST", "/next"): pageCall("window.mantraDoor.next()")
        case ("POST", "/prev"): pageCall("window.mantraDoor.prev()")
        case ("POST", "/fullscreen"):   // v26: {on: true|false, ui: true|false}; on without ui = the page alone (Esc brings the UI back)
            let on = (a["on"] as? Bool) ?? true, ui = (a["ui"] as? Bool) ?? true
            pageCall("window.mantraDoor.fullscreen(\(on), \(ui))")
        case ("POST", "/mode"):         // v38: the footer's mode, book | audio (tests)
            let m = ((a["mode"] as? String) ?? "").lowercased()
            guard ["read", "book", "audio"].contains(m) else { return done(["ok": false, "message": "mode: read or audio"]) }
            pageCall("window.mantraDoor.mode(\(Door.js(m)))")
        case ("POST", "/goto"):
            let n = (a["page"] as? NSNumber)?.intValue ?? Int((a["page"] as? String) ?? "") ?? 0
            guard n > 0 else { return done(["ok": false, "message": "page (1-based) is required"]) }
            pageCall("window.mantraDoor.goto(\(n))")
        case ("POST", "/engine"):
            let e = ((a["engine"] as? String) ?? "").lowercased()
            guard ["live", "local", "edge", "modal"].contains(e) else { return done(["ok": false, "message": "engine: live, local, edge or modal"]) }
            if e == "modal" { return pageCall("window.mantraDoor.engineNow('ivan')") }     // v57
            pageCall("window.mantraDoor.engine(\(Door.js(e)))")
        case ("POST", "/voice"):
            guard let v = a["voice"] as? String, !v.isEmpty else { return done(["ok": false, "message": "voice is required"]) }
            pageCall("window.mantraDoor.voice(\(Door.js(v)))")
        case ("GET", "/voices"):        // v48 (ER4)
            page("window.mantraDoor.voices()") { r in
                guard var o = r as? [String: Any] else { return done(["ok": false, "message": "the page is not ready"]) }
                o["engines"] = (o["engines"] as? [String])?.map(Door.outside)
                o["rows"] = (o["rows"] as? [[String: Any]])?.map { x in var x = x; x["engine"] = Door.outside((x["engine"] as? String) ?? ""); return x }
                done(o)
            }
        case ("POST", "/voices/window"): pageCall("window.mantraDoor.voicesWindow(\((a["open"] as? Bool) ?? true))")
        case ("POST", "/voices/filter"):
            var f: [String: Any] = [:]
            for k in ["search", "language"] { if let v = a[k] as? String { f[k] = v } }
            if let e = a["engines"] as? [String] { f["engines"] = e.map(Door.inside) }
            if let n = Door.int(a["stars"]) { guard (0...10).contains(n) else { return done(["ok": false, "message": "stars: 0 to 10"]) }; f["stars"] = n }
            if let o = a["sort"] as? String { guard ["", "stars", "popular"].contains(o) else { return done(["ok": false, "message": "sort: stars, popular or empty"]) }; f["sort"] = o }
            guard let d = try? JSONSerialization.data(withJSONObject: f), let t = String(data: d, encoding: .utf8) else { return done(["ok": false]) }
            pageCall("window.mantraDoor.voicesFilter(\(t))")
        case ("GET", "/voices/ratings"): done(Stars.shared.all)      // v49 (ER4b)
        case ("POST", "/voices/rate"):
            guard let e = (a["engine"] as? String).map(Door.inside), let v = a["voice"] as? String else { return done(["ok": false, "message": "engine and voice are required"]) }
            if let n = Door.int(a["press"]), (1...10).contains(n) { return pageCall("window.mantraDoor.voicePress(\(Door.js(e)), \(Door.js(v)), \(n))") }
            guard let n = Door.int(a["stars"]), (0...10).contains(n) else { return done(["ok": false, "message": "stars: 1 to 10, 0 = none"]) }
            pageCall("window.mantraDoor.voiceRate(\(Door.js(e)), \(Door.js(v)), \(n))")
        case ("POST", "/voices/choose"), ("POST", "/voices/sample"):
            guard let e = (a["engine"] as? String).map(Door.inside), let v = a["voice"] as? String else { return done(["ok": false, "message": "engine and voice are required"]) }
            pageCall("window.mantraDoor.\(path == "/voices/choose" ? "voiceChoose" : "voiceSample")(\(Door.js(e)), \(Door.js(v)))")
        case ("POST", "/speed"):        // v45
            func num(_ k: String) -> Double? { (a[k] as? NSNumber)?.doubleValue ?? (a[k] as? String).flatMap(Double.init) }
            if let s = num("step"), s != 0 { return pageCall("window.mantraDoor.stepSpeed(\(s > 0 ? 1 : -1))") }
            guard let v = num("speed"), v.isFinite else { return done(["ok": false, "message": "speed (0.8 to 4, on the scale) or step (1 | -1) is required"]) }
            pageCall("window.mantraDoor.speed(\(v))")
        case ("POST", "/device"):
            let n = (a["name"] as? String) ?? (a["device"] as? String) ?? ""
            guard au.setDevice(n) else { return done(["ok": false, "message": "no such output; GET /devices lists them", "devices": au.devices()]) }
            reader?.webView.evaluateJavaScript("window.mantraOutRefresh && window.mantraOutRefresh()", completionHandler: nil)
            withState()
        case ("POST", "/menu"):     // v14: open a flat menu (out | speed | voice | ocr | contents | close) for a picture of it OPEN
            let n = ((a["name"] as? String) ?? "").lowercased()
            guard ["out", "speed", "voice", "ocr", "contents", "close"].contains(n) else { return done(["ok": false, "message": "name: out, speed, voice, ocr, contents or close"]) }
            reader?.webView.evaluateJavaScript("window.mantraMenu && window.mantraMenu(\(Door.js(n)))", completionHandler: nil)
            done(["ok": true, "menu": n])
        case ("POST", "/strip"):
            au.setStrip(db: (a["db"] as? NSNumber)?.floatValue, mute: a["mute"] as? Bool)
            reader?.webView.evaluateJavaScript("window.mantraOutRefresh && window.mantraOutRefresh()", completionHandler: nil)
            withState()
        default:
            done(["ok": false, "message": "GET /export; POST /export {path, replace | stop}; GET /state /text /pages /words /selection /contents /devices /voices /voices/ratings; POST /select {from, to | page | none} /copy /view {page|text} /pages/drawer {open} /pages/select {pages | all | none} /pages/copy /voices/window {open} /voices/filter {search, engines, language, stars, sort} /voices/rate {engine, voice, stars} /voices/choose {engine, voice} /voices/sample {engine, voice} /open {path} /play /pause /prepare {on} /next /prev /goto {page} /fullscreen {on, ui} /engine {live|local|edge|modal} /voice {voice} /speed {speed | step} /device {name} /strip {db, mute} /menu {name}"])
        }
    }

    /// v57: MODAL is "ivan" inside the page (the name it has on the phone)
    private static func inside(_ e: String) -> String { e == "modal" ? "ivan" : e }
    private static func outside(_ e: String) -> String { e == "ivan" ? "modal" : e }
    private static func int(_ x: Any?) -> Int? { (x as? NSNumber)?.intValue ?? (x as? String).flatMap(Int.init) }
    private static func js(_ s: String) -> String {
        let d = try? JSONSerialization.data(withJSONObject: [s]); let a = d.flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        return String(a.dropFirst().dropLast())
    }
}
