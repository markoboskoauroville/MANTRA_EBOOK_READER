// Stars.swift (v49, ER4b, Marko 27.12.2026: "I can give it star ratings from 1 to 10 ... and then I can later filter my custom
// stars"): what HE thinks of each voice, kept per engine AND voice ("local|kira"), outside the app so an update never touches it:
//   ~/Library/Application Support/<bundle id>/voice_stars.json   {"stars": {"local|kira": 9}, "chosen": {"local|kira": 3}}
// chosen = how often he chose the voice in the reader (the first word in the "popular" order).
import Foundation

final class Stars {
    static let shared = Stars()
    private(set) var stars: [String: Int] = [:]
    private(set) var chosen: [String: Int] = [:]
    let file: URL

    private init() {
        let id = Bundle.main.bundleIdentifier ?? "community.auroville.ebookreader"
        file = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/\(id)/voice_stars.json")
        guard let d = try? Data(contentsOf: file) else { return }
        guard let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else {
            // a file that cannot be read is put aside, never written over
            try? FileManager.default.moveItem(at: file, to: file.appendingPathExtension("damaged-\(Int(Date().timeIntervalSince1970))"))
            return
        }
        stars = (j["stars"] as? [String: Int]) ?? [:]
        chosen = (j["chosen"] as? [String: Int]) ?? [:]
    }

    var all: [String: Any] { ["ok": true, "stars": stars, "chosen": chosen, "file": file.path] }

    /// 1 to 10; 0 takes the rating away
    func rate(_ key: String, _ n: Int) -> [String: Any] {
        guard (0...10).contains(n) else { return ["ok": false, "error": "stars: 1 to 10, 0 = none"] }
        let old = stars[key]
        stars[key] = n == 0 ? nil : n
        if save() { return all }
        stars[key] = old
        return ["ok": false, "error": "The stars could not be saved."]
    }

    func count(_ key: String) -> [String: Any] {
        chosen[key, default: 0] += 1
        return save() ? all : ["ok": false, "error": "The choice could not be counted."]
    }

    private func save() -> Bool {
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: ["stars": stars, "chosen": chosen], options: [.prettyPrinted, .sortedKeys]).write(to: file, options: .atomic)
            return true
        } catch { return false }
    }
}
