// Prepare.swift (v50, ER2c, 27.12.2026): 'Prepare this chapter': every sentence of a chapter made with the chosen cloned
// voice before it is read (a clone needs 3 to 6 times the length of the sound). The page (web/prepare.js) gives the
// sentences; the loop is here, not in the page, because macOS slows a hidden window's page down.
// One sentence at a time, into the reader's own cache. Before each one it waits
//   - while the Voice Engine speaks to him: GET /speaking, on and not paused (held by the microphone guard = still speaking;
//     a reading he paused himself does not hold it). /health does not tell this;
//   - while the reading itself needs the clone (Speech.cloneBusy).
import Foundation
import WebKit

final class Prepare {
    private unowned let speech: Speech
    private let q = DispatchQueue(label: "prepare", qos: .utility)     // serial: a new chapter starts after the old one's last sentence
    private let lock = NSLock()
    private var current = 0                                            // the job wanted now; 0 = none
    init(_ s: Speech) { speech = s }

    private func wanted(_ id: Int) -> Bool { lock.lock(); defer { lock.unlock() }; return current == id }
    func stop() { lock.lock(); current = 0; lock.unlock() }

    func start(id: Int, texts: [String], voice: String, model: String, book: String, web: WKWebView?) {
        lock.lock(); current = id; lock.unlock()
        q.async { [weak self, weak web] in
            let awake = ProcessInfo.processInfo.beginActivity(options: .userInitiated, reason: "preparing a chapter")
            self?.run(id, texts, voice, model, book, web)
            ProcessInfo.processInfo.endActivity(awake)
        }
    }

    private func run(_ id: Int, _ texts: [String], _ voice: String, _ model: String, _ book: String, _ web: WKWebView?) {
        var made = Set(texts.filter { speech.has($0, voice: voice, model: model, book: book) })
        var secs = 0.0, letters = 0, error = ""
        func tell(_ running: Bool, _ waiting: String = "") {
            var left = Set<String>(), n = 0
            for t in texts where !made.contains(t) && left.insert(t).inserted { n += t.count }
            var o: [String: Any] = ["id": id, "running": running, "done": texts.filter { made.contains($0) }.count,
                                    "total": texts.count, "waiting": waiting, "error": error]
            if letters > 0 { o["left_s"] = Int((secs / Double(letters) * Double(n)).rounded()) }
            guard let d = try? JSONSerialization.data(withJSONObject: o), let j = String(data: d, encoding: .utf8) else { return }
            DispatchQueue.main.async { web?.evaluateJavaScript("window.mantraPrepare && window.mantraPrepare(\(j))", completionHandler: nil) }
        }
        tell(true)
        // twice: a refused sentence is asked again after the others
        rounds: for _ in 0..<2 {
            for t in texts where !made.contains(t) {
                var said = ""
                while wanted(id) {
                    let why = speaking() ? "voice" : speech.cloneBusy ? "book" : ""
                    if why != said { tell(true, why); said = why }
                    if why.isEmpty { break }
                    Thread.sleep(forTimeInterval: 0.5)
                }
                guard wanted(id) else { break rounds }
                if speech.has(t, voice: voice, model: model, book: book) { made.insert(t); tell(true); continue }   // the reading made it meanwhile
                let t0 = Date()
                let r = speech.sentence(text: t, engine: "local", voice: voice, model: model, book: book, ahead: true)
                if (r["ok"] as? Bool) == true {
                    made.insert(t); secs += Date().timeIntervalSince(t0); letters += t.count; error = ""
                } else {
                    error = (r["error"] as? String) ?? "no answer"
                    if error.contains("not running") { break rounds }
                }
                tell(wanted(id))
            }
        }
        tell(false)
    }

    private func speaking() -> Bool {
        guard let d = speech.get(Speech.engineURL + "/speaking", timeout: 3),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], (j["on"] as? Bool) == true else { return false }
        return (j["paused"] as? Bool) != true || !((j["held"] as? String) ?? "").isEmpty
    }
}

extension Speech {
    /// the chapters prepared, by their first section, per book and voice: beside the clips, so Settings > Clear takes both
    func prepared(book: String, who: String, section: Int?, on: Bool) -> [Int] {
        let dir = bookDir(book), f = dir.appendingPathComponent("prepared.json")
        var all = (try? JSONSerialization.jsonObject(with: Data(contentsOf: f))) as? [String: [Int]] ?? [:]
        guard let n = section else { return all[who] ?? [] }
        var s = Set(all[who] ?? [])
        if on { s.insert(n) } else { s.remove(n) }
        all[who] = s.sorted()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let d = try? JSONSerialization.data(withJSONObject: all) { try? d.write(to: f, options: .atomic) }
        return all[who] ?? []
    }
}
