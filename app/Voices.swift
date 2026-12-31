// Voices.swift (v48, ER4, Marko 27.12.2026: "you just put one button, voice, and then search window is opening up"): the voices
// of one engine as rows for the search window (web/voicewindow.js). Nothing is typed into the reader: every list is read
// when the window opens.
//   local = GET :8837/v1/voices    (v55) the clones on disk now; one dropped into his watch folder is there at the next opening
//   edge  = GET :8837/edge/voices
//   live  = Speechify GET /v1/voices with his own keys (a list costs nothing), kept for a day in the app's caches
// A row: engine, id, name, lang, gender ("" = not told, never guessed); live also model and preview, local also
// label (v55: no text of its recording any more, its ▶ says the sentence of web/samples.js in its language). v49: pick = the maker's own choice, 1 the best
// (Speechify's staff_pick_rank, within a language; the place in Edge's "picks"), only where the maker gives one.
import Foundation

extension Speech {
    /// Beatrice's model where the voice has it (English voices only), else the one every voice has, in its own language
    /// (measured 27.12.2026: Lada hr-HR and Aadhya te-IN speak with it, word marks included)
    static let otherModel = "simba-3.0"

    func voiceRows(_ engine: String) -> [String: Any] {
        switch engine {
        case "local":
            guard let v = clones(timeout: 6) else { return ["ok": false, "error": "Local clone: the Voice Engine is not running."] }
            return ["ok": true, "rows": v.compactMap { o -> [String: String]? in
                guard let n = o["id"] as? String else { return nil }
                let g = str(o["gender"])
                return ["engine": "local", "id": n, "name": Speech.title(n), "lang": str(o["language"]), "gender": g == "notSpecified" ? "" : g,
                        "label": str(o["display_name"])]
            }]
        case "ivan": return modal.rows()          // v57 (Modal.swift)
        case "edge":
            var picks: [String] = []
            guard let v = list(Speech.engineURL + "/edge/voices", timeout: 20, { picks = ($0["picks"] as? [String]) ?? [] }) else { return ["ok": false, "error": "Edge: the Voice Engine is not running."] }
            return ["ok": true, "rows": v.compactMap { o -> [String: String]? in
                guard let n = o["name"] as? String else { return nil }
                return ["engine": "edge", "id": n, "name": Speech.edgeName(n), "lang": str(o["lang"]), "gender": str(o["gender"]).lowercased(),
                        "pick": picks.firstIndex(of: n).map { String($0 + 1) } ?? ""]
            }]
        default: return speechifyRows()
        }
    }

    private func str(_ x: Any?) -> String { (x as? String) ?? "" }

    private func list(_ url: String, timeout: Double, _ also: ([String: Any]) -> Void = { _ in }) -> [[String: Any]]? {
        guard let data = get(url, timeout: timeout), let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        also(j)
        return j["voices"] as? [[String: Any]]
    }

    /// "gabrijela-marko" -> "Gabrijela Marko"
    static func title(_ n: String) -> String {
        n.split(whereSeparator: { "-_ ".contains($0) }).map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

    /// "en-US-AvaMultilingualNeural" -> "Ava Multilingual"
    static func edgeName(_ n: String) -> String {
        let last = n.split(separator: "-").last.map(String.init) ?? n
        return last.replacingOccurrences(of: "Neural$", with: "", options: .regularExpression)
            .replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression)
    }

    private func speechifyRows() -> [String: Any] {
        let kept = cacheRoot.deletingLastPathComponent().appendingPathComponent("speechify_voices.json")
        let old = (try? Data(contentsOf: kept)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: String]] }
        let age = ((try? kept.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate).map { -$0.timeIntervalSinceNow } ?? .infinity
        if let old, age < 86400, old.first?["pick"] != nil { return ["ok": true, "rows": old] }      // a list kept by v48 has no picks
        var rows: [[String: String]] = [], cursor = ""
        for _ in 0..<40 {                          // the list comes in pages of 200
            var u = URLComponents(string: "https://api.sws.speechify.com/v1/voices")!
            u.queryItems = [URLQueryItem(name: "limit", value: "1000")] + (cursor.isEmpty ? [] : [URLQueryItem(name: "cursor", value: cursor)])
            let r = withKey { _ in URLRequest(url: u.url!, timeoutInterval: 30) }
            guard r.code == 200, let d = r.data, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let v = j["voices"] as? [[String: Any]] else {
                if let old { return ["ok": true, "rows": old] }        // yesterday's list is better than none
                return ["ok": false, "error": "Speechify: " + (r.error ?? (r.code == 0 ? "it cannot be reached." : "it answered \(r.code)."))]
            }
            for o in v {
                guard let id = o["id"] as? String else { continue }
                let models = (o["models"] as? [[String: Any]] ?? []).compactMap { $0["name"] as? String }
                let model = models.contains(Speech.models[0]) ? Speech.models[0] : models.contains(Speech.otherModel) ? Speech.otherModel : models.last ?? Speech.otherModel
                rows.append(["engine": "live", "id": id, "name": (o["display_name"] as? String) ?? id, "lang": str(o["locale"]),
                             "gender": str(o["gender"]), "model": model, "preview": str(o["preview_audio"]),
                             "pick": (o["staff_pick_rank"] as? NSNumber)?.stringValue ?? ""])
            }
            cursor = str(j["next_cursor"])
            if (j["has_more"] as? Bool) != true || cursor.isEmpty { break }
        }
        try? FileManager.default.createDirectory(at: kept.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let d = try? JSONSerialization.data(withJSONObject: rows) { try? d.write(to: kept, options: .atomic) }
        return ["ok": true, "rows": rows]
    }

    /// Speechify's own recorded sample of a voice, in its language: free, kept as a file for the native player
    func preview(_ s: String) -> [String: Any] {
        guard let u = URL(string: s), u.scheme == "https", let h = u.host, h.hasSuffix(".speechify.com") else { return ["ok": false, "error": "no sample"] }
        let dir = cacheRoot.appendingPathComponent("samples"), f = dir.appendingPathComponent(String(hash(s).prefix(24)) + ".mp3")
        if !FileManager.default.fileExists(atPath: f.path) {
            guard let d = get(s, timeout: 30), !d.isEmpty else { return ["ok": false, "error": "Speechify's sample cannot be reached."] }
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            guard (try? d.write(to: f, options: .atomic)) != nil else { return ["ok": false, "error": "The sample could not be kept."] }
        }
        return ["ok": true, "file": f.path]
    }
}
