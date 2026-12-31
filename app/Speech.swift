// Speech.swift: the voice of the book (v3, Marko 19.12.2026: "book reader and book which reads you").
// Two engines, one sentence at a time, each sentence's audio + word marks cached per book (never bought twice):
//   live  = Speechify, voice Beatrice (beatrice_32, simba-3.2, the model his ears approved) or, v48, any other of its voices
//           (app/Voices.swift), word marks free with the audio.
//   local = a cloned voice of the Voice Engine on this Mac, asked in Speechify's shape (v55: http://127.0.0.1:8837 GET /v1/voices,
//           POST /v1/audio/speech with exact:true = measured word times); no key on this Mac.
//   edge  = (v10, R8) Microsoft Edge's neural voices, free, no key: also through the Voice Engine (/say engine "edge"), which
//           holds edge-tts and upgrades it when Microsoft changes its token; marks are Edge's word boundaries on the words.
//   ivan  = (v57) MODAL: his cloned voices on a graphics card, the same two calls (Modal.swift).
// KEYS: read at runtime from the key FILE he picks in Settings (the standard Open panel; the path is remembered in
// UserDefaults "speechifyKeyFile"). Keys are found by shape (sk_...), rotated when one is spent or refused. A key is never
// logged, never sent to the page: the page only learns the count, which one is in use and its last 4 characters.
// The page asks with webkit.messageHandlers.speech.postMessage({...}) and awaits the reply (WKScriptMessageHandlerWithReply).
import AppKit
import CryptoKit
import NaturalLanguage
import UniformTypeIdentifiers
import WebKit

final class Speech: NSObject, WKScriptMessageHandlerWithReply {
    static let speechifyURL = URL(string: "https://api.sws.speechify.com/v1/audio/speech")!
    static let voiceID = "beatrice_32"
    static let models = ["simba-3.2"]          // approved by his ears (13.11.2026); a newer one only after his A/B
    /// the one mouth of this Mac; MANTRA_VOICE_URL = a stand-in mouth, only for tools/edge/test_edge_refused.py
    static let testURL = ProcessInfo.processInfo.environment["MANTRA_VOICE_URL"]
    static let testCopy = testURL != nil || ProcessInfo.processInfo.environment["MANTRA_TEST_COPY"] != nil
    static let engineURL = testURL ?? "http://127.0.0.1:8837"

    private let d = UserDefaults.standard
    private var keys: [String] = []
    private var keyIndex = 0                    // the key in use; spent ones are skipped
    private var spent = Set<Int>()
    private var keysLoadedFrom = ""
    private let q = DispatchQueue(label: "speech.keys")
    private lazy var preparing = Prepare(self)  // v50 (ER2c): a whole chapter made before it is read (Prepare.swift)
    let modal = Modal()                         // v57
    private let cloneLock = NSLock()
    private var cloneAsked = 0, cloneLast = Date.distantPast
    private var cloneLangs: [String: String] = [:]      // v55: the clones as last listed, id -> language
    /// v50: the reading waits for the clone now, or did a moment ago (it asks sentence after sentence)
    var cloneBusy: Bool { cloneLock.lock(); defer { cloneLock.unlock() }; return cloneAsked > 0 || Date().timeIntervalSince(cloneLast) < 1.5 }

    var cacheRoot: URL { URL(fileURLWithPath: Speech.cacheRootPath) }
    static var cacheRootPath: String {
        let id = Bundle.main.bundleIdentifier ?? "community.auroville.ebookreader"
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Caches/\(id)/speech").path
    }

    // MARK: keys
    var keyFile: String { d.string(forKey: "speechifyKeyFile") ?? "" }

    private func loadKeys() {
        let path = keyFile
        guard path != keysLoadedFrom || keys.isEmpty else { return }
        keysLoadedFrom = path
        keys = []; spent = []; keyIndex = 0
        guard !path.isEmpty, let txt = try? String(contentsOfFile: path, encoding: .utf8) else { return }
        let re = try! NSRegularExpression(pattern: "\\bsk_[A-Za-z0-9_-]{40,}")
        for m in re.matches(in: txt, range: NSRange(txt.startIndex..., in: txt)) {
            let k = String(txt[Range(m.range, in: txt)!])
            if !keys.contains(k) { keys.append(k) }
        }
        keyIndex = min(max(0, d.integer(forKey: "speechifyKeyIndex")), max(0, keys.count - 1))
    }

    func keyStatus() -> [String: Any] {
        q.sync {
            loadKeys()
            let name = keyFile.isEmpty ? "" : (keyFile as NSString).lastPathComponent
            let left = keys.indices.filter { !spent.contains($0) }.count
            return ["file": name, "path": keyFile, "count": keys.count, "left": left,
                    "inUse": keys.isEmpty ? 0 : keyIndex + 1, "last4": keys.isEmpty ? "" : String(keys[keyIndex].suffix(4))]
        }
    }

    func chooseKeyFile(_ done: @escaping ([String: Any]) -> Void) {
        let p = NSOpenPanel()
        p.title = "Choose the Speechify key file"
        p.message = "A text file with one or more Speechify API keys (sk_…). The keys stay in that file."
        p.allowedContentTypes = [.plainText, .text, .data]
        p.allowsMultipleSelection = false
        if !keyFile.isEmpty { p.directoryURL = URL(fileURLWithPath: keyFile).deletingLastPathComponent() }
        if p.runModal() == .OK, let u = p.url {
            q.sync { d.set(u.path, forKey: "speechifyKeyFile"); d.set(0, forKey: "speechifyKeyIndex"); keysLoadedFrom = "" }
        }
        done(keyStatus())
    }

    // MARK: the page asks
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let b = m.body as? [String: Any], let type = b["type"] as? String else { return replyHandler(nil, "bad message") }
        let reply: ([String: Any]) -> Void = { r in DispatchQueue.main.async { replyHandler(r, nil) } }
        switch type {
        case "getPrefs":
            reply(["prefs": d.dictionary(forKey: "readPrefs") ?? [:]])
        case "setPrefs":
            if let p = b["prefs"] as? [String: Any] { d.set(p, forKey: "readPrefs") }
            reply([:])
        case "status":
            DispatchQueue.global().async { reply(self.status()) }
        case "chooseKeyFile":
            chooseKeyFile { reply($0) }
        case "clearCache":
            try? FileManager.default.removeItem(at: cacheRoot)
            DispatchQueue.global().async { reply(self.status()) }
        case "showCache":
            try? FileManager.default.createDirectory(at: cacheRoot, withIntermediateDirectories: true)
            NSWorkspace.shared.open(cacheRoot); reply([:])
        case "language":            // v47: the language of a page's text (ISO code), by the Mac itself
            let l = NLLanguageRecognizer.dominantLanguage(for: (b["text"] as? String) ?? "")
            reply(["lang": l?.rawValue ?? ""])
        case "voices":              // v48 (ER4): every voice of one engine, for the search window (Voices.swift)
            let e = (b["engine"] as? String) ?? ""
            DispatchQueue.global(qos: .userInitiated).async { reply(self.voiceRows(e)) }
        case "ivan":                // v57: Voices on Modal: set up, and the voices as last listed (check = asked now)
            let check = (b["check"] as? Bool) ?? false
            DispatchQueue.global(qos: .userInitiated).async { reply(self.modal.status(check: check)) }
        case "ivanAddress":
            modal.setAddress((b["url"] as? String) ?? "")
            DispatchQueue.global(qos: .userInitiated).async { reply(self.modal.status(check: true)) }
        case "ivanKeyFile":
            modal.chooseKeyFile()
            DispatchQueue.global(qos: .userInitiated).async { reply(self.modal.status(check: true)) }
        case "stars":               // v49 (ER4b): his stars and how often he chose each voice (Stars.swift)
            reply(Stars.shared.all)
        case "rate":
            reply(Stars.shared.rate((b["key"] as? String) ?? "", (b["stars"] as? NSNumber)?.intValue ?? -1))
        case "chosen":
            reply(Stars.shared.count((b["key"] as? String) ?? ""))
        case "preview":
            let u = (b["url"] as? String) ?? ""
            DispatchQueue.global(qos: .userInitiated).async { reply(self.preview(u)) }
        case "prepare":             // v50 (ER2c)
            preparing.start(id: (b["id"] as? NSNumber)?.intValue ?? 0, texts: (b["texts"] as? [String]) ?? [], voice: (b["voice"] as? String) ?? "",
                            model: (b["model"] as? String) ?? "", book: (b["book"] as? String) ?? "book", web: m.webView)
            reply([:])
        case "prepareStop": preparing.stop(); reply([:])
        case "have":                // how many of these sentences the clone has made already
            let texts = (b["texts"] as? [String]) ?? [], voice = (b["voice"] as? String) ?? "", model = (b["model"] as? String) ?? "", book = (b["book"] as? String) ?? "book"
            DispatchQueue.global().async { reply(["done": texts.filter { self.has($0, voice: voice, model: model, book: book) }.count]) }
        case "prepared":
            reply(["sections": prepared(book: (b["book"] as? String) ?? "book", who: (b["who"] as? String) ?? "",
                                        section: (b["section"] as? NSNumber)?.intValue, on: (b["on"] as? Bool) ?? true)])
        case "sentence":
            let text = (b["text"] as? String) ?? ""
            let engine = (b["engine"] as? String) ?? "live"
            let voice = (b["voice"] as? String) ?? ""
            let model = (b["model"] as? String) ?? "pocket"
            let book = (b["book"] as? String) ?? "book"
            DispatchQueue.global(qos: .userInitiated).async {
                reply(self.sentence(text: text, engine: engine, voice: voice, model: model, book: book, ready: (b["ready"] as? Bool) ?? false, lang: (b["lang"] as? String) ?? ""))
            }
        default: replyHandler(nil, "unknown \(type)")
        }
    }

    func status() -> [String: Any] {
        var s: [String: Any] = ["keys": keyStatus(), "cache": cacheRoot.path, "cacheBytes": folderSize(cacheRoot)]
        // the local engine: up, and its cloned voices
        if let all = clones(timeout: 2) {
            var langs: [String: String] = [:]       // v48: a clone's model follows the voice's own language
            for v in all { if let n = v["id"] as? String, let l = v["language"] as? String { langs[n] = l } }
            s["engine"] = ["up": true, "voices": all.compactMap { $0["id"] as? String }, "langs": langs]
        } else {
            s["engine"] = ["up": false, "voices": [String]()]
        }
        // v10 (R8): Edge, through the same Voice Engine (its voices: Voices.swift)
        if let data = get(Speech.engineURL + "/edge/voices", timeout: 6),
           let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            s["edge"] = ["up": true, "version": (j["version"] as? String) ?? "", "repair": (j["repair"] as? String) ?? ""]
        } else {
            s["edge"] = ["up": false, "version": "", "repair": ""]
        }
        return s
    }

    // MARK: one sentence: from the cache, or made now
    func bookDir(_ book: String) -> URL { cacheRoot.appendingPathComponent(String(hash(book).prefix(16))) }
    private func clip(_ who: String, _ text: String, _ book: String) -> URL { bookDir(book).appendingPathComponent(String(hash(who + "\n" + text).prefix(24))) }
    func has(_ text: String, voice: String, model: String, book: String) -> Bool {
        let base = clip("local2|\(voice)|\(model)", text, book)
        return ["mp3", "json"].allSatisfy { FileManager.default.fileExists(atPath: base.appendingPathExtension($0).path) }
    }

    /// ahead = asked by Prepare, not by the reading; ready = only when it is made already (v51)
    func sentence(text: String, engine: String, voice: String, model: String, book: String, ahead: Bool = false, ready: Bool = false, lang: String = "") -> [String: Any] {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return ["ok": false, "error": "empty sentence"] }
        let liveVoice = voice.isEmpty ? Speech.voiceID : voice, liveModel = model.hasPrefix("simba") ? model : Speech.models[0]
        let hr = lang.isEmpty ? "hr" : lang
        let who = engine == "ivan" ? "modal|\(voice)|\(hr)" : engine == "live" ? "live|\(liveVoice)|\(liveModel)" : engine == "edge" ? "edge2|\(voice)" : "local2|\(voice)|\(model)"
        let dir = bookDir(book), base = clip(who, text, book)
        let mp3 = base.appendingPathExtension("mp3"), js = base.appendingPathExtension("json")
        // v9 (R9, R6 point 4): the clip is handed over as its FILE (played natively on the chosen device), never as base64
        if FileManager.default.fileExists(atPath: mp3.path), let m = try? Data(contentsOf: js),
           let marks = try? JSONSerialization.jsonObject(with: m) {
            return ["ok": true, "file": mp3.path, "marks": marks, "cached": true]
        }
        if ready { return ["ok": false, "error": "not made yet"] }
        if engine == "ivan" {
            let r = modal.make(text, voice: voice, lang: hr)
            guard let (audio, guess) = r.made else { return ["ok": false, "why": r.why, "error": r.error] }
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            guard (try? audio.write(to: mp3, options: .atomic)) != nil else { return ["ok": false, "why": "none", "error": "The clip could not be kept."] }
            let marks = (try? Pauses.loudness(mp3)).map { Pauses.fit(guess, text, $0) } ?? guess
            if let m = try? JSONSerialization.data(withJSONObject: marks) { try? m.write(to: js, options: .atomic) }
            return ["ok": true, "file": mp3.path, "marks": marks, "cached": false]
        }
        let counts = engine == "local" && !ahead
        if counts { cloneLock.lock(); cloneAsked += 1; cloneLock.unlock() }
        defer { if counts { cloneLock.lock(); cloneAsked -= 1; cloneLast = Date(); cloneLock.unlock() } }
        let made = engine == "live" ? speechify(text, voice: liveVoice, model: liveModel) : engine == "edge" ? edge(text, voice: voice) : local(text, voice: voice, model: model)
        guard let r = made.0 else { return ["ok": false, "error": made.1 ?? "no audio", "allSpent": made.1 == Speech.allSpent] }
        let (audio, marks) = r
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? audio.write(to: mp3, options: .atomic)
        if let m = try? JSONSerialization.data(withJSONObject: marks) { try? m.write(to: js, options: .atomic) }
        return ["ok": true, "file": mp3.path, "marks": marks, "cached": false]
    }

    static let allSpent = "Every Speechify key is at its limit."

    /// Speechify: the key in use; on 401/402/403/429 the next key, until one works or none is left (error = no key to ask with).
    func withKey(_ build: (String) -> URLRequest) -> (data: Data?, code: Int, error: String?) {
        while true {
            let key: String? = q.sync {
                loadKeys()
                if keys.isEmpty { return nil }
                if spent.contains(keyIndex), let n = keys.indices.first(where: { !spent.contains($0) }) { keyIndex = n; d.set(n, forKey: "speechifyKeyIndex") }
                return spent.contains(keyIndex) ? nil : keys[keyIndex]
            }
            guard let key else { return (nil, 0, q.sync { keys.isEmpty } ? "No Speechify key found." : Speech.allSpent) }
            var req = build(key)
            req.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
            let (data, code) = send(req)
            if [401, 402, 403, 429].contains(code) {
                q.sync {                           // v48: only the key that was refused (another call may have moved on already)
                    if let i = keys.firstIndex(of: key) { spent.insert(i); NSLog("[Speech] Speechify key %d of %d refused (%d), the next one", i + 1, keys.count, code) }
                }
                continue
            }
            return (data, code, nil)
        }
    }

    private func speechify(_ text: String, voice: String, model: String) -> ((Data, [[String: Double]])?, String?) {
        let r = withKey { _ in
            var req = URLRequest(url: Speech.speechifyURL, timeoutInterval: 120)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["input": text, "voice_id": voice, "model": model, "audio_format": "mp3"])
            return req
        }
        if let e = r.error { return (nil, e) }
        guard r.code == 200, let data = r.data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let audio = Speech.audio(j)
        else { return (nil, r.code == 0 ? "Speechify cannot be reached." : "Speechify answered \(r.code).") }
        return ((audio, Speech.flatMarks(j["speech_marks"], count: text.utf16.count)), nil)
    }

    /// Speechify speech marks (nested chunks) to [{s, e, t}]: character offsets into the text, start in seconds.
    /// The same walk as MA Reader Web's sp_tokens (server.py).
    static func flatMarks(_ marks: Any?, count n: Int) -> [[String: Double]] {
        var flat: [[String: Any]] = []
        func walk(_ x: Any?) {
            if let a = x as? [Any] { a.forEach(walk); return }
            guard let o = x as? [String: Any] else { return }
            let kids = (o["chunks"] as? [Any]) ?? (o["nestedChunks"] as? [Any]) ?? []
            if !kids.isEmpty { kids.forEach(walk); return }
            if o["start_time"] != nil || o["startTime"] != nil { flat.append(o) }
        }
        walk(marks)
        func num(_ o: [String: Any], _ a: String, _ b: String) -> Double? { ((o[a] ?? o[b]) as? NSNumber)?.doubleValue }
        var out: [[String: Double]] = []
        for o in flat {
            guard let s0 = num(o, "start", "startOffset"), let t = num(o, "start_time", "startTime") else { continue }
            let s = max(0, min(Double(n), s0)), e = max(s, min(Double(n), num(o, "end", "endOffset") ?? s))
            if e > s { out.append(["s": s, "e": e, "t": t / 1000]) }
        }
        return out.sorted { ($0["t"]!, $0["s"]!) < ($1["t"]!, $1["s"]!) }
    }

    /// v55 (ER-V1): the clones of the Voice Engine, GET /v1/voices: [{id, language, display_name, prepared, ...}]; nil = not running.
    /// The list there also names Beatrice, who is Speechify and costs money: she is LIVE here, never LOCAL.
    func clones(timeout: Double) -> [[String: Any]]? {
        guard let data = get(Speech.engineURL + "/v1/voices", timeout: timeout),
              let all = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return nil }
        let own = all.filter { ($0["engine"] as? String) == "clone" }
        cloneLock.lock(); defer { cloneLock.unlock() }
        cloneLangs = [:]
        for v in own { if let n = v["id"] as? String { cloneLangs[n] = (v["language"] as? String) ?? "" } }
        return own
    }
    private func cloneLang(_ voice: String) -> String? { cloneLock.lock(); defer { cloneLock.unlock() }; return cloneLangs[voice] }

    /// v55 (ER-V1, Marko 27.12.2026: "this is how my ebook reader will also ask for voice, which are trained"): the Voice Engine's
    /// POST /v1/audio/speech. A voice_id it does not know is answered there with its CURRENT voice, which can be Beatrice (paid):
    /// so only a voice of the list is asked for, and an answer by any other voice is refused.
    private func local(_ text: String, voice: String, model: String) -> ((Data, [[String: Double]])?, String?) {
        let down = "The Voice Engine is not running (127.0.0.1:8837)."
        if cloneLang(voice) == nil, clones(timeout: 10) == nil { return (nil, down) }
        guard let lang = cloneLang(voice) else { return (nil, voice.isEmpty ? "No cloned voice is chosen." : "The Voice Engine has no cloned voice called \(voice).") }
        var body: [String: Any] = ["input": text, "voice_id": voice, "model": model, "audio_format": "mp3", "exact": true]   // exact: measured word times (R6)
        if !lang.isEmpty { body["language"] = lang }
        var req = URLRequest(url: URL(string: Speech.engineURL + "/v1/audio/speech")!, timeoutInterval: 300)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let (data, code) = send(req)
        let j = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        if code == 400 || code == 404, let e = j["error"] as? String { return (nil, e) }
        guard code == 200, let audio = Speech.audio(j) else { return (nil, code == 0 ? down : "The Voice Engine answered \(code).") }
        guard (j["engine"] as? String) == "clone", (j["voice"] as? String) == voice else {
            cloneLock.lock(); cloneLangs[voice] = nil; cloneLock.unlock()       // deleted meanwhile: the list is read again
            return (nil, "The Voice Engine has no cloned voice called \(voice).")
        }
        return ((audio, Speech.flatMarks(j["speech_marks"], count: text.utf16.count)), nil)
    }

    /// audio_data of an answer in Speechify's shape
    static func audio(_ j: [String: Any]) -> Data? {
        (j["audio_data"] as? String).flatMap { Data(base64Encoded: $0) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// v10 (R8): an Edge voice through the Voice Engine. A refusal comes back as the engine's own reason (400 + error),
    /// which the page shows before it falls back to LOCAL.
    private func edge(_ text: String, voice: String) -> ((Data, [[String: Double]])?, String?) {
        var body: [String: Any] = ["text": text, "engine": "edge"]
        if !voice.isEmpty { body["voice"] = voice }
        // v46 (ER1, measured 27.12.2026): Microsoft's Gabrijela took 5-17 s to its first sound and closed some requests at
        // about 12.5 s with no audio, for every caller on this Mac; the same sentence asked again was read. So a refusal is
        // asked again here, up to 4 times within 40 s, for the sentences made ahead too: a refusal there costs no silence.
        let t0 = Date()
        var r = say(body)
        for pause in [0.3, 1.0, 2.0] {
            guard r.0 == nil, let e = r.1, e.hasPrefix("Edge voice"), Date().timeIntervalSince(t0) < 40 else { break }
            NSLog("[Speech] Edge refused after %.1f s, asked again: %@", Date().timeIntervalSince(t0), String(e.prefix(120)))
            Thread.sleep(forTimeInterval: pause)
            r = say(body)
        }
        if r.0 == nil, let e = r.1, !e.contains("not running") { return (nil, "EDGE: " + e) }
        return r
    }

    /// EDGE only since v55: POST /say, then the clip by its url
    private func say(_ body: [String: Any]) -> ((Data, [[String: Double]])?, String?) {
        var req = URLRequest(url: URL(string: Speech.engineURL + "/say")!, timeoutInterval: 300)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let (data, code) = send(req)
        if code == 400, let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let e = j["error"] as? String {
            return (nil, e)
        }
        guard code == 200, let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let url = j["url"] as? String, let audio = get(Speech.engineURL + url, timeout: 60), !audio.isEmpty
        else { return (nil, code == 0 ? "The Voice Engine is not running (127.0.0.1:8837)." : "The Voice Engine answered \(code).") }
        let toks = (j["tokens"] as? [[String: Any]] ?? []).compactMap { o -> [String: Double]? in
            guard let s = (o["s"] as? NSNumber)?.doubleValue, let e = (o["e"] as? NSNumber)?.doubleValue,
                  let t = (o["t"] as? NSNumber)?.doubleValue else { return nil }
            return ["s": s, "e": e, "t": t]
        }
        return ((audio, toks), nil)
    }

    // MARK: small helpers
    // v29 (R6): URLSession.shared allows 6 connections to one host; sentences made ahead filled them and Play's sentence
    // waited behind. The page now keeps at most 6 made ahead + the one Play needs; this session allows 16.
    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.httpMaximumConnectionsPerHost = 16
        return URLSession(configuration: c)
    }()
    private func send(_ req: URLRequest) -> (Data?, Int) {
        let sem = DispatchSemaphore(value: 0)
        var out: (Data?, Int) = (nil, 0)
        Speech.session.dataTask(with: req) { data, resp, _ in
            out = (data, (resp as? HTTPURLResponse)?.statusCode ?? 0); sem.signal()
        }.resume()
        sem.wait()
        return out
    }

    func get(_ s: String, timeout: Double) -> Data? {
        guard let u = URL(string: s) else { return nil }
        let (data, code) = send(URLRequest(url: u, timeoutInterval: timeout))
        return code == 200 ? data : nil
    }

    func hash(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined() }

    private func folderSize(_ u: URL) -> Int {
        guard let e = FileManager.default.enumerator(at: u, includingPropertiesForKeys: [.fileSizeKey]) else { return 0 }
        var n = 0
        for case let f as URL in e { n += (try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
        return n
    }
}
