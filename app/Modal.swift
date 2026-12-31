// Modal.swift (v57, Marko 31.12.2026: "please now make it work with my engine over modal"): engine MODAL, his cloned voices on a
// graphics card that sleeps until it is asked. It answers the Voice Engine's two calls (GET /v1/voices, POST /v1/audio/speech). In the
// page (web/speech.js, shared with the phone) this engine is called "ivan"; at the door it is "modal".
// ADDRESS and KEY FILE: UserDefaults "modalAddress" and "modalKeyFile" (Settings). The key is read from that file at every request, sent
// to that address only, never kept, logged or shown to the page.
import AppKit
import AVFoundation

final class Modal: NSObject, URLSessionTaskDelegate {
    private let d = UserDefaults.standard, env = ProcessInfo.processInfo.environment
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 170; c.urlCache = nil
        return URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }()
    struct Answer { var data: Data? = nil; var code = 0; var cut = false }

    var address: String {
        let s = (env["MANTRA_MODAL_URL"] ?? d.string(forKey: "modalAddress") ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/ \n"))
        return s.isEmpty || s.contains("://") ? s : "https://" + s
    }
    var keyFile: String { env["MANTRA_MODAL_KEY_FILE"] ?? d.string(forKey: "modalKeyFile") ?? "" }
    private var key: String { ((try? String(contentsOfFile: keyFile, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
    /// the key crosses the internet: https and nothing else (this Mac itself: tests)
    private var safe: Bool { URL(string: address).map { !($0.host ?? "").isEmpty && ($0.scheme == "https" || $0.host == "127.0.0.1") } ?? false }

    // MARK: asking
    /// Modal hands a long wait over with 303 to an address of its own server: followed there with the key, and nowhere else
    func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest n: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let a = task.originalRequest?.url
        guard let b = n.url, a?.scheme == b.scheme, a?.host == b.host, a?.port == b.port else { return completionHandler(nil) }
        var q = n; q.setValue(task.originalRequest?.value(forHTTPHeaderField: "Authorization"), forHTTPHeaderField: "Authorization"); q.timeoutInterval = 170
        completionHandler(q)
    }
    /// 500 and 502 = the machine was taken away, asked again; so is a connection lost while it worked
    private func ask(_ path: String, _ body: [String: Any]? = nil) -> Answer {
        guard safe, let u = URL(string: address + path) else { return Answer(code: -1) }
        var q = URLRequest(url: u, timeoutInterval: 170), a = Answer()
        let k = key
        if !k.isEmpty { q.setValue("Bearer " + k, forHTTPHeaderField: "Authorization") }
        if let body { q.httpMethod = "POST"; q.setValue("application/json", forHTTPHeaderField: "Content-Type"); q.httpBody = try? JSONSerialization.data(withJSONObject: body) }
        for pause in [1.0, 3.0, 0] {
            let sem = DispatchSemaphore(value: 0)
            session.dataTask(with: q) { data, r, e in
                a = Answer(data: data, code: (r as? HTTPURLResponse)?.statusCode ?? 0, cut: [NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut].contains((e as NSError?)?.code ?? 0))
                sem.signal()
            }.resume()
            sem.wait()
            if a.code != 500 && a.code != 502 && !a.cut { break }
            NSLog("[Modal] %@ (%d), asked again", a.cut ? "connection lost" : "refused", a.code)
            Thread.sleep(forTimeInterval: pause)
        }
        return a
    }
    /// what the page does (late = asked again soon; away, password, none = later; refused = not this sentence) and the words for his eyes
    private func says(_ a: Answer) -> (String, String) {
        let v = "Voices on Modal"
        switch a.code {
        case -1: return address.isEmpty ? ("none", "\(v) has no address (Settings).") : ("password", "The address of \(v) must begin with https://.")
        case 401, 403: return ("password", key.isEmpty ? "\(v) needs its key file (Settings)." : "The key of \(v) is not right (Settings).")
        case _ where a.cut: return ("late", "The connection was lost, asked again.")
        case 0: return ("away", "\(v) cannot be reached.")
        case 503 where (json(a)?["late"] as? Bool) == false: return ("none", "The voice is not on its server yet.")
        case 300...399, 503, 504: return ("late", "\(v) is waking up.")
        case 402, 429: return ("none", "\(v) answered \(a.code): perhaps the spending limit.")
        default: return ("refused", "\(v) answered \(a.code).")
        }
    }
    private func json(_ a: Answer) -> [String: Any]? { a.data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }

    // MARK: the voices. The list is kept a day: asking for it wakes the graphics card, which costs money
    private var list: URL { URL(fileURLWithPath: Speech.cacheRootPath).deletingLastPathComponent().appendingPathComponent("modal_voices.json") }
    private var voices: [[String: Any]] { (try? Data(contentsOf: list)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? [] }
    func status(check: Bool) -> [String: Any] {
        var why = ""
        if check, !address.isEmpty {
            let a = ask("/v1/voices")
            let v = (a.code == 200 ? a.data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } : nil) ?? []
            if v.contains(where: { $0["id"] is String }), let data = a.data {
                try? FileManager.default.createDirectory(at: list.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: list, options: .atomic)
            } else { why = a.code == 200 ? "The address answers, but it has no voices yet." : says(a).1 }
        }
        let v = voices.compactMap { $0["id"] as? String }
        return ["set": !address.isEmpty, "address": address, "keyFile": (keyFile as NSString).lastPathComponent, "up": why.isEmpty && !v.isEmpty, "why": why, "voices": v]
    }
    func rows() -> [String: Any] {
        if address.isEmpty { return ["ok": true, "rows": [[String: String]]()] }
        let age = ((try? FileManager.default.attributesOfItem(atPath: list.path))?[.modificationDate] as? Date).map { -$0.timeIntervalSinceNow } ?? .infinity
        let why = age > 86400 || voices.isEmpty ? status(check: true)["why"] as? String ?? "" : ""
        let v = voices
        if v.isEmpty { return ["ok": false, "error": why] }
        return ["ok": true, "rows": v.compactMap { o -> [String: String]? in
            guard let n = o["id"] as? String else { return nil }
            return ["engine": "ivan", "id": n, "name": Speech.title(n), "lang": (o["language"] as? String) ?? "hr", "gender": "", "label": (o["display_name"] as? String) ?? ""]
        }]
    }
    func setAddress(_ s: String) {
        if s != d.string(forKey: "modalAddress") { try? FileManager.default.removeItem(at: list) }
        d.set(s.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "modalAddress")
    }
    func chooseKeyFile() {                       // main thread
        let p = NSOpenPanel()
        p.title = "Choose the key file of Voices on Modal"; p.message = "A text file that holds the key and nothing else. The key stays in that file."
        p.allowsMultipleSelection = false
        if !keyFile.isEmpty { p.directoryURL = URL(fileURLWithPath: keyFile).deletingLastPathComponent() }
        if p.runModal() == .OK, let u = p.url { d.set(u.path, forKey: "modalKeyFile") }
    }

    // MARK: one piece of text
    func make(_ text: String, voice: String, lang: String) -> (made: (Data, [[String: Double]])?, why: String, error: String) {
        let a = ask("/v1/audio/speech", ["input": text, "voice_id": voice, "language": String(lang.prefix(2)), "audio_format": "mp3"])
        guard a.code == 200, let j = json(a), (j["voice"] as? String) == voice, let sound = Speech.audio(j) else { let s = says(a); return (nil, s.0, s.1) }
        return ((sound, Speech.flatMarks(j["speech_marks"], count: text.utf16.count)), "", "")
    }
}

/// Where the words of a clip are, when the engine only shares its length out among the letters (measured 31.12.2026: up to 1 s early, median
/// 0.34 s). The pauses of the clip are heard: the letters are shared out over the sounding parts only, and the ends of sentences and
/// commas are laid on the pauses they belong to (then median 0.07 s). The same rule as the phone's Pauses.kt.
enum Pauses {
    static let step = 0.02, quietDB = -25.0, least = 0.1, reach = 0.4

    /// the loudness of every 20 ms
    static func loudness(_ f: URL) throws -> [Double] {
        let file = try AVAudioFile(forReading: f), rate = file.processingFormat.sampleRate, n = Int(rate * step), ch = Int(file.processingFormat.channelCount)
        guard file.length > 0, let b = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)) else { return [] }
        try file.read(into: b)
        guard let x = b.floatChannelData else { return [] }
        return stride(from: 0, to: Int(b.frameLength) - n + 1, by: n).map { at in
            var sum = 0.0
            for c in 0..<ch { for k in at..<at + n { let v = Double(x[c][k]); sum += v * v } }
            return (sum / Double(n * ch)).squareRoot() + 1 / 32768.0
        }
    }

    /// the marks with their times laid on the clip's own pauses; anything unclear = as they came
    static func fit(_ m: [[String: Double]], _ text: String, _ loud: [Double]) -> [[String: Double]] {
        guard m.count > 1, loud.count > 9 else { return m }
        let top = loud.sorted()[(loud.count - 1) * 95 / 100], quiet = loud.map { 20 * log10($0 / top) < quietDB }
        var parts: [(Double, Double)] = [], p = 0, i = 0                  // the sounding parts, in seconds
        while i < quiet.count {
            var j = i; while j < quiet.count, quiet[j] == quiet[i] { j += 1 }
            if quiet[i], Double(j - i) * step >= least - 1e-9 || i == 0 || j == quiet.count { if i > p { parts.append((Double(p) * step, Double(i) * step)) }; p = j }
            i = j
        }
        if p < quiet.count { parts.append((Double(p) * step, Double(quiet.count) * step)) }
        guard let last = parts.last else { return m }
        let t = text as NSString
        let words = m.map { o -> String in let s = min(Int(o["s"]!), t.length), e = min(max(s, Int(o["e"]!)), t.length); return t.substring(with: NSRange(location: s, length: e - s)) }
        let w = words.map { Double(max(1, $0.filter { $0.isLetter || $0.isNumber }.count)) + 1 }
        let all = parts.reduce(0) { $0 + $1.1 - $1.0 }, sum = w.reduce(0, +)
        var at = [0.0]; for x in w { at.append(at.last! + x / sum * all) }
        var v = 0.0; let b = parts.dropLast().map { q -> Double in v += q.1 - q.0; return v }, long = b.indices.map { parts[$0 + 1].0 - parts[$0].1 }
        let has = { (s: String, r: String) in s.range(of: r, options: .regularExpression) != nil }
        let ends = words.dropLast().enumerated().filter { has($0.element, "[.?!,;:…]\\W*$") }.map { ($0.offset + 1, has($0.element, "[.?!…]\\W*$")) }
        // the cheapest way to lay the ends on the pauses, both in order; an end may have no pause and a pause no end
        var cost = Array(repeating: Array(repeating: 0.0, count: b.count + 1), count: ends.count + 1), how = Array(repeating: Array(repeating: 0, count: b.count + 1), count: ends.count + 1)
        for e in 0..<ends.count { for q in 0...b.count {
            var best = cost[e][q] + (ends[e].1 ? 1.5 : 0.5), h = 0
            if q > 0 {
                let both = cost[e][q - 1] + abs(at[ends[e].0] - b[q - 1]) / reach - min(long[q - 1], 0.6)
                if cost[e + 1][q - 1] < best { best = cost[e + 1][q - 1]; h = 1 }
                if both < best { best = both; h = 2 }
            }
            cost[e + 1][q] = best; how[e + 1][q] = h
        } }
        var fixed = [(w.count, all)], e = ends.count, q = b.count
        while e > 0 { switch how[e][q] { case 2: fixed.append((ends[e - 1].0, b[q - 1])); e -= 1; q -= 1; case 1: q -= 1; default: e -= 1 } }
        fixed.append((0, 0)); fixed.reverse()
        var out: [[String: Double]] = []
        for (from, to) in zip(fixed, fixed.dropFirst()) {
            let span = w[from.0..<to.0].reduce(0, +); var c = 0.0
            for k in from.0..<to.0 {
                var x = from.1 + (to.1 - from.1) * c / span, time = last.1; c += w[k]
                for (a, z) in parts { if x < z - a - 1e-6 { time = a + x; break }; x -= z - a }
                out.append(["s": m[k]["s"]!, "e": m[k]["e"]!, "t": (time * 1000).rounded() / 1000])
            }
        }
        return out
    }
}
