// Export.swift (v53, ER5a): a scanned book as a small PDF. Marko, 27.12.2026: "add option to export any book which is only bitmap
// to PDF, which is reduced in size. Its text is converted to font, not to bitmap, and the pictures are kept."
// Each page: drawn at the scan's own sharpness; the lines the OCR knows become real text at their place, width and height, in the reading
// order of web/scan.js (exportLines); the ink no line covers is a picture, cut out: line art in 16 greys, a photo as JPEG; the paper is white.
// Text on a flat coloured ground is lifted out of the picture and set over it. Unsure, slanted or formula lines stay pictures.
// A language the Mac's OCR does not know (it writes c for č and says nothing): the page stays a picture whole, and the app says so.
import AppKit
import CoreText
import NaturalLanguage
import PDFKit
// v54: a picture of flat ink in one colour goes to VectorCraft and comes back as paths (Craft.swift); kept only when smaller and true to the scan.

final class Export {
    static let shared = Export()
    weak var web: BookWebView?
    private let lock = NSLock()
    private var info: [String: Any] = ["running": false]
    private var stopped = false
    var state: [String: Any] { lock.lock(); defer { lock.unlock() }; return info }
    private func set(_ d: [String: Any]) { lock.lock(); info.merge(d) { $1 }; lock.unlock() }
    private var isStopped: Bool { lock.lock(); defer { lock.unlock() }; return stopped }
    func stop() { lock.lock(); stopped = true; lock.unlock() }

    /// nil = started, else why not
    func start(_ open: ScanBook?, to out: URL, replace: Bool) -> String? {
        guard let open else { return "a scanned book must be open (page pictures without text)" }
        let same = out.resolvingSymlinksInPath().path.lowercased() == open.url.resolvingSymlinksInPath().path.lowercased()
        if same { return "that is the book itself: choose another name" }
        if !replace && FileManager.default.fileExists(atPath: out.path) { return "a file with this name is there already" }
        guard FileManager.default.isWritableFile(atPath: out.deletingLastPathComponent().path) else { return "this folder cannot be written to" }
        guard let book = ScanBook(url: open.url, token: "", lang: open.lang, cacheRoot: open.dir.deletingLastPathComponent().deletingLastPathComponent()) else { return "the book cannot be read" }
        lock.lock()
        if info["running"] as? Bool == true { lock.unlock(); return "an export is running already" }
        stopped = false; info = ["running": true, "ok": true, "path": out.path, "done": 0, "total": book.count, "step": "reading"]
        lock.unlock()
        Thread.detachNewThread { self.run(book, out) }
        return nil
    }

    private func tell() {
        guard let d = try? JSONSerialization.data(withJSONObject: state), let s = String(data: d, encoding: .utf8) else { return }
        DispatchQueue.main.async { self.web?.evaluateJavaScript("window.mantraExport?.(\(s))", completionHandler: nil) }
    }

    // MARK: the language
    private static let known = Set(Scan.languages.map { String($0.split(separator: "-")[0]) })
    static func name(_ code: String) -> String { Locale(identifier: "en").localizedString(forLanguageCode: code) ?? code }
    /// the language of a text when it is certain
    private static func language(_ t: String, _ sure: Double) -> String? {
        guard t.filter(\.isLetter).count >= 80 else { return nil }
        let r = NLLanguageRecognizer(); r.processString(t)
        guard let (l, p) = r.languageHypotheses(withMaximum: 1).first, p >= sure else { return nil }
        return String(l.rawValue.split(separator: "-")[0])
    }
    /// for the Save panel: a language the OCR does not know, from the pages recognised so far
    static func unknown(_ b: ScanBook) -> String? {
        let t = (0..<b.count).filter { FileManager.default.fileExists(atPath: b.file($0).path) }.prefix(20).map { text(b.recognised($0)) }.joined(separator: " ")
        return language(t, 0.5).flatMap { known.contains($0) ? nil : name($0) }
    }
    private static func text(_ p: [String: Any]) -> String { (p["lines"] as? [[String: Any]] ?? []).compactMap { $0["t"] as? String }.joined(separator: " ") }

    // MARK: the run
    private func run(_ b: ScanBook, _ out: URL) {
        let n = b.count, half = out.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString).part")
        func end(_ d: [String: Any]) { try? FileManager.default.removeItem(at: half); set(d.merging(["running": false]) { $1 }); tell() }
        // 1. every page recognised, the language of the book and of each page
        seen = [:]
        var langs: [String?] = [], votes: [String: Int] = [:]
        for i in 0..<n {
            if isStopped { return end(["ok": false, "message": "stopped"]) }
            autoreleasepool {
                let t = Export.text(b.recognised(i, sure: true))
                for w in Export.words(t) { seen[w, default: 0] += 1 }
                langs.append(Export.language(t, 0.95))
                if let l = Export.language(t, 0.6) { votes[l, default: 0] += t.count }
            }
            set(["done": i + 1]); if i % 3 == 0 { tell() }
        }
        let main = votes.max { $0.value < $1.value }?.key
        // 2. the pages
        guard let pdf = CGContext(half as CFURL, mediaBox: nil, [kCGPDFContextCreator: APP_NAME] as CFDictionary) else { return end(["ok": false, "message": "the file cannot be written"]) }
        var whole: [Int] = [], strange: [String: Int] = [:], silent = 0, vectors = 0, flat = 0
        for i in 0..<n {
            if isStopped { pdf.closePDF(); return end(["ok": false, "message": "stopped"]) }
            set(["done": i, "step": "writing"]); if i % 3 == 0 { tell() }
            let l = langs[i] ?? main, bad = l.map { !Export.known.contains($0) } ?? false
            let p = b.recognised(i)
            let lines = bad ? [] : order(p, [i - 2, i - 1, i + 1, i + 2].filter { $0 >= 0 && $0 < n }.map { b.recognised($0) }, l)
            guard bad || lines != nil else { pdf.closePDF(); return end(["ok": false, "message": "page \(i + 1): the reading order did not come"]) }
            autoreleasepool {
                let hasText = !Export.text(p).isEmpty
                guard let page = Page(b, i, p) else { whole.append(i + 1); silent += 1; pdf.beginPDFPage(nil); pdf.endPDFPage(); return }
                var box = CGRect(origin: .zero, size: page.size)
                pdf.beginPage(mediaBox: &box)
                if bad && hasText { page.whole(pdf); whole.append(i + 1); strange[Export.name(l!), default: 0] += 1 }
                else if page.draw(pdf, lines ?? []) == 0 && page.pictures > 0 { whole.append(i + 1); silent += 1 }
                pdf.endPage(); vectors += page.vectors; flat += page.flat
            }
        }
        pdf.closePDF()
        if isStopped { return end(["ok": false, "message": "stopped"]) }
        Craft.pack(half, pages: n)
        do {
            if FileManager.default.fileExists(atPath: out.path) { _ = try FileManager.default.replaceItemAt(out, withItemAt: half) }
            else { try FileManager.default.moveItem(at: half, to: out) }
        } catch { return end(["ok": false, "message": "the file could not be saved: \(error.localizedDescription)"]) }
        var note = strange.sorted { $0.value > $1.value }.map { "The Mac's OCR does not know \($0.key): \($0.value) page\($0.value == 1 ? " stays a picture" : "s stay pictures"), letters as printed, not searchable." }
        if silent > 0 { note.append("No text recognised on \(silent) page\(silent == 1 ? "" : "s"): kept as picture\(silent == 1 ? "" : "s").") }
        if flat > 0 && Craft.vector == nil { note.append("VectorCraft is not on this Mac: line drawings stay bitmaps.") }
        end(["ok": true, "vectors": vectors, "done": n, "step": "ready", "before": b.bytes, "after": Export.size(out), "language": main ?? "", "picture_pages": whole, "note": note.joined(separator: " ")])
    }
    static func size(_ u: URL) -> Int { ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? Int) ?? 0 }

    // the OCR can be sure and wrong (a bent line: "nohude en the game theory as A indiat"): a line with two words that neither the Mac's
    // dictionary nor any other place of the book has stays a picture. Names (a capital) and halves of parted words do not count
    private var seen: [String: Int] = [:]
    private static func words(_ t: String) -> [String] { t.split { !$0.isLetter && $0 != "'" && $0 != "’" }.map(String.init).filter { $0.count >= 4 && $0.first!.isLowercase } }
    private func doubt(_ ls: [[String: Any]], _ lang: String?) -> [[String: Any]] {
        let sp = NSSpellChecker.shared
        guard let lang, let dict = sp.availableLanguages.first(where: { $0.hasPrefix(lang) }) else { return ls }
        var parted = false
        return ls.map { l in
            let t = l["t"] as? String ?? ""
            var w = Export.words(t)
            if parted, let f = t.split(separator: " ").first, let g = w.first, f.hasPrefix(g) { w.removeFirst() }
            parted = t.hasSuffix("-")
            if parted, !w.isEmpty { w.removeLast() }
            let strange = w.filter { seen[$0, default: 0] < 2 && sp.checkSpelling(of: $0, startingAt: 0, language: dict, wrap: false, inSpellDocumentWithTag: 0, wordCount: nil).location != NSNotFound }
            return strange.count >= 2 ? l.merging(["c": 0]) { $1 } : l
        }
    }

    /// the lines of a page in reading order, as web/scan.js has it (columns parted, headers first, labels and footers last)
    private func order(_ p: [String: Any], _ near: [[String: Any]], _ lang: String?) -> [[String: Any]]? {
        let sem = DispatchSemaphore(value: 0)
        var got: [[String: Any]]?
        DispatchQueue.main.async {
            guard let web = self.web else { sem.signal(); return }
            web.callAsyncJavaScript("return window.mantraExportLines(p, near)", arguments: ["p": p, "near": near], in: nil, in: .page) { r in
                if case .success(let v) = r { got = (v as? [[String: Any]]).map { self.doubt($0, lang) } }
                sem.signal()
            }
        }
        return sem.wait(timeout: .now() + 30) == .success ? got : nil
    }
}

// MARK: one page
private final class Page {
    let size: CGSize                       // in points
    private(set) var pictures = 0, vectors = 0, flat = 0     // flat = pictures VectorCraft could be asked about
    private let W: Int, H: Int, px: [UInt8], k: Double     // the page's pixels (RGBA); k = pixels per OCR unit
    private let ptPerPx: Double

    init?(_ b: ScanBook, _ i: Int, _ p: [String: Any]) {
        guard let (cg, size) = b.sharp(i), let ow = (p["w"] as? NSNumber)?.doubleValue, ow > 0 else { return nil }
        self.size = size; W = cg.width; H = cg.height; k = Double(W) / ow; ptPerPx = Double(size.width) / Double(W)
        var buf = [UInt8](repeating: 255, count: W * H * 4)
        let (w, h) = (W, H)
        buf.withUnsafeMutableBytes { m in
            let c = CGContext(data: m.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
            c?.interpolationQuality = .high
            c?.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        px = buf
    }

    struct Box { var x0: Int, y0: Int, x1: Int, y1: Int; var w: Int { x1 - x0 }; var h: Int { y1 - y0 }
        func grown(_ dx: Int, _ dy: Int, _ W: Int, _ H: Int) -> Box { Box(x0: max(0, x0 - dx), y0: max(0, y0 - dy), x1: min(W, x1 + dx), y1: min(H, y1 + dy)) }
        func meets(_ b: Box) -> Bool { x0 < b.x1 && b.x0 < x1 && y0 < b.y1 && b.y0 < y1 } }
    typealias RGB = (r: Int, g: Int, b: Int)
    private struct Line { var t: String, box: Box, areas: [Box], tilt: Double, ground: RGB, color: RGB, dense: Double, onPaper: Bool }

    @inline(__always) private func at(_ x: Int, _ y: Int) -> RGB { let o = (y * W + x) * 4; return (Int(px[o]), Int(px[o + 1]), Int(px[o + 2])) }
    @inline(__always) private func lum(_ c: RGB) -> Int { (c.r * 77 + c.g * 150 + c.b * 29) >> 8 }
    @inline(__always) private func tint(_ c: RGB, _ d: RGB) -> Int { abs((c.r - c.g) - (d.r - d.g)) + abs((c.g - c.b) - (d.g - d.b)) }
    private func middle(_ a: [RGB]) -> RGB { let m = a.count / 2; guard !a.isEmpty else { return (255, 255, 255) }
        return (a.map(\.r).sorted()[m], a.map(\.g).sorted()[m], a.map(\.b).sorted()[m]) }

    // the paper: in squares of 32 pixels the light tone; the tone most squares have is the paper, near it = its shading
    private var paper: RGB = (255, 255, 255), light = true, bw = 0
    private var level: [Int] = [], kept: [Box] = []        // kept = the words that stay in the picture: no line beside them cuts them
    private func findPaper() {
        let s = 32; bw = (W + s - 1) / s; let bh = (H + s - 1) / s
        var tone = [RGB](), hist = [Int](repeating: 0, count: 256)
        for by in 0..<bh { for bx in 0..<bw {
            var a: [RGB] = []
            for y in stride(from: by * s, to: min(H, by * s + s), by: 3) { for x in stride(from: bx * s, to: min(W, bx * s + s), by: 3) { a.append(at(x, y)) } }
            a.sort { lum($0) < lum($1) }
            let top = a.suffix(max(1, a.count / 3)), n = top.count
            let c: RGB = (top.reduce(0) { $0 + $1.r } / n, top.reduce(0) { $0 + $1.g } / n, top.reduce(0) { $0 + $1.b } / n)
            tone.append(c); hist[lum(c)] += 1
        } }
        let peak = (0..<256).max { a, b in func sum(_ m: Int) -> Int { hist[max(0, m - 5)...min(255, m + 5)].reduce(0, +) }; return sum(a) < sum(b) } ?? 255
        paper = middle(tone.filter { abs(lum($0) - peak) <= 5 }); light = peak >= 165
        level = tone.map { abs(lum($0) - peak) < 45 && tint($0, paper) < 22 ? lum($0) : peak }
    }
    @inline(__always) private func isInk(_ x: Int, _ y: Int) -> Bool { let c = at(x, y); return level[(y >> 5) * bw + (x >> 5)] - lum(c) > 38 || tint(c, paper) > 30 }

    /// lines -> text or not. nil = it stays in the picture
    private func asText(_ l: [String: Any]) -> Line? {
        func n(_ k: String) -> Double { (l[k] as? NSNumber)?.doubleValue ?? 0 }
        guard let t = l["t"] as? String, !t.isEmpty, n("w") > 0, n("h") > 0, n("c") >= 0.6, !Page.formula(t) else { return nil }
        let em = Double(CTLineGetTypographicBounds(Page.line(t, 100, false, nil), nil, nil, nil)) / 100
        if t.count >= 4, n("mh") > 2.6 * n("w") / max(em, 0.1) || abs(n("tilt")) > 0.12 { return nil }   // slanted or upright writing
        let b = Box(x0: Int(n("x") * k), y0: Int(n("y") * k), x1: Int((n("x") + n("w")) * k), y1: Int((n("y") + n("h")) * k)).grown(0, 0, W, H)
        guard b.w > 2, b.h > 2 else { return nil }
        let words = (l["words"] as? [[NSNumber]] ?? []).map { w -> Box in let v = w.map { $0.doubleValue * k }
            return Box(x0: Int(v[0]), y0: Int(v[1]), x1: Int(v[0] + v[2]), y1: Int(v[1] + v[3])).grown(0, 0, W, H) }.filter { $0.w > 0 && $0.h > 0 }
        guard !words.isEmpty else { return nil }
        // the ground: the tone most of the words' boxes have (letters cover less than half); none = over a photo
        var spots: [RGB] = [], hist = [Int](repeating: 0, count: 256)
        for w in words { for y in stride(from: w.y0, to: w.y1, by: 2) { for x in stride(from: w.x0, to: w.x1, by: 2) { let c = at(x, y); spots.append(c); hist[lum(c)] += 1 } } }
        func near(_ m: Int) -> Int { hist[max(0, m - 14)...min(255, m + 14)].reduce(0, +) }
        let peak = (0..<256).max { near($0) < near($1) } ?? 255, g = middle(spots.filter { abs(lum($0) - peak) <= 14 }), gl = lum(g)
        guard near(peak) * 100 >= spots.count * 38 else { return nil }
        let up = max(2, Int(n("mh") * k) / 8), side = up * 2
        var far = 0
        for c in spots { far = max(far, abs(lum(c) - gl)) }
        guard far > 25 else { return nil }
        let ink = spots.filter { abs(lum($0) - gl) * 10 > far * 6 }
        var c = middle(ink)
        let onPaper = light && abs(gl - lum(paper)) < 45 && tint(g, paper) < 22
        if onPaper && max(c.r, c.g, c.b) - min(c.r, c.g, c.b) < 40 { c = (0, 0, 0) }
        return Line(t: t, box: b, areas: words.map { $0.grown(side, up, W, H) }, tilt: n("tilt"), ground: g, color: c, dense: Double(ink.count) / Double(max(spots.count, 1)), onPaper: onPaper)
    }
    /// a formula: the OCR's guess of it is not text (rule from SOURCE_OF_TRUTH_BOOKS rebuild_scanned_pdf.py)
    private static func formula(_ t: String) -> Bool {
        let words = t.split(separator: " ").filter { $0.filter(\.isLetter).count >= 3 }.count
        return words < 3 && t.filter { "=+*^_|<>≤≥∑∫√∂∆Δ{}[]~".contains($0) }.count >= 2
    }

    private static let sans = "Helvetica" as CFString, sansBold = "Helvetica-Bold" as CFString
    private static func line(_ t: String, _ size: CGFloat, _ bold: Bool, _ color: CGColor?) -> CTLine {
        var a: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName(bold ? sansBold : sans, size, nil), NSAttributedString.Key(kCTLigatureAttributeName as String): 0]
        if let color { a[NSAttributedString.Key(kCTForegroundColorAttributeName as String)] = color }
        return CTLineCreateWithAttributedString(NSAttributedString(string: t, attributes: a))
    }
    private func rect(_ b: Box) -> CGRect { CGRect(x: Double(b.x0) * ptPerPx, y: Double(size.height) - Double(b.y1) * ptPerPx, width: Double(b.w) * ptPerPx, height: Double(b.h) * ptPerPx) }

    /// the page as text and pictures; how many lines became text
    func draw(_ pdf: CGContext, _ raw: [[String: Any]]) -> Int {
        findPaper()
        var lines: [Line] = []
        kept = []
        for l in raw {
            if let t = asText(l) { lines.append(t); continue }
            for w in l["words"] as? [[NSNumber]] ?? [] { let v = w.map { $0.doubleValue * k }; kept.append(Box(x0: Int(v[0]), y0: Int(v[1]), x1: Int(v[0] + v[2]), y1: Int(v[1] + v[3])).grown(0, 0, W, H)) }
        }
        let hs = lines.map(\.box.h).sorted(), mh = hs.isEmpty ? max(12, H / 70) : hs[hs.count / 2]
        var found: [(Box, [Line])] = []
        for b in light ? regions(lines, mh) : [Box(x0: 0, y0: 0, x1: W, y1: H)] { found.append((b, lines.filter { $0.areas.contains { $0.meets(b) } })) }
        pictures(pdf, found)
        // the text: a line's size is the one that fills its printed width (the OCR's heights wobble), near the body's size = the body's
        let sizes = lines.map { min(Double($0.box.h) * ptPerPx * 1.35, Double($0.box.w) * ptPerPx * 100 / max(1, CTLineGetTypographicBounds(Page.line($0.t, 100, false, nil), nil, nil, nil))) }, body = sizes.sorted().dropFirst(sizes.count / 2).first ?? 10
        let dense = lines.map(\.dense).sorted().dropFirst(lines.count / 2).first ?? 0
        for (l, own) in zip(lines, sizes) {
            let bold = l.t.count > 7 && l.t.split(separator: " ").count <= 8 && l.dense > dense * 1.6, w = Double(l.box.w) * ptPerPx
            func wide(_ s: Double) -> Double { max(0.01, CTLineGetTypographicBounds(Page.line(l.t, s, bold, nil), nil, nil, nil)) }
            let s = abs(own - body) < body * 0.2 ? body : own
            let c = CGColor(red: Double(l.color.r) / 255, green: Double(l.color.g) / 255, blue: Double(l.color.b) / 255, alpha: 1)
            let r = rect(l.box)
            pdf.saveGState()
            // the middle of the line stands still, a tilted line keeps its tilt
            pdf.translateBy(x: r.midX, y: r.midY); pdf.rotate(by: -atan(l.tilt)); pdf.translateBy(x: -w / 2, y: -0.33 * s); pdf.scaleBy(x: w / wide(s), y: 1)
            pdf.textPosition = .zero
            CTLineDraw(Page.line(l.t, s, bold, c), pdf)
            pdf.restoreGState()
        }
        return lines.count
    }

    /// the ink outside the text, joined into pictures
    private func regions(_ lines: [Line], _ mh: Int) -> [Box] {
        let s = max(2, W / 600), gw = W / s, gh = H / s
        var on = [Bool](repeating: false, count: gw * gh)
        for y in 0..<gh { for x in 0..<gw {
            var n = 0
            for dy in 0..<s { for dx in 0..<s where isInk(x * s + dx, y * s + dy) { n += 1 } }
            on[y * gw + x] = n * 6 >= s * s
        } }
        // the scanner's dark band: ink that starts at the paper's edge and ends within a twelfth of the page (a full-page photo does not end)
        func trim(_ n: Int, _ at: (Int) -> Int) { var k = 0; while k < n && (on[at(k)] || k < 2) { k += 1 }; if k < n / 12 { for j in 0..<k { on[at(j)] = false } } }
        for x in 0..<gw { trim(gh) { $0 * gw + x }; trim(gh) { (gh - 1 - $0) * gw + x } }
        for y in 0..<gh { trim(gw) { y * gw + $0 }; trim(gw) { y * gw + gw - 1 - $0 } }
        let all = on
        for l in lines { for a in l.areas { for y in a.y0 / s..<min(gh, a.y1 / s + 1) { for x in a.x0 / s..<min(gw, a.x1 / s + 1) { on[y * gw + x] = false } } } }
        for a in kept where a.w > 0 && a.h > 0 { for y in a.y0 / s..<min(gh, a.y1 / s + 1) { for x in a.x0 / s..<min(gw, a.x1 / s + 1) { on[y * gw + x] = all[y * gw + x] } } }
        // near bits belong together: a walk over cells up to `reach` apart
        let reach = max(1, mh * 9 / 20 / s)
        var seen = [Bool](repeating: false, count: gw * gh), found: [Box] = []
        for start in 0..<gw * gh where on[start] && !seen[start] {
            var stack = [start], b = Box(x0: gw, y0: gh, x1: 0, y1: 0), n = 0
            seen[start] = true
            while let c = stack.popLast() {
                let x = c % gw, y = c / gw; n += 1
                b = Box(x0: min(b.x0, x), y0: min(b.y0, y), x1: max(b.x1, x + 1), y1: max(b.y1, y + 1))
                for yy in max(0, y - reach)...min(gh - 1, y + reach) { for xx in max(0, x - reach)...min(gw - 1, x + reach) {
                    let q = yy * gw + xx; if on[q] && !seen[q] { seen[q] = true; stack.append(q) }
                } }
            }
            let p = Box(x0: b.x0 * s, y0: b.y0 * s, x1: min(W, b.x1 * s), y1: min(H, b.y1 * s))
            if n < 4 || max(p.w, p.h) < mh / 3 { continue }                                          // dust, the tail of a letter
            let edge = p.x0 < W / 80 || p.x1 > W - W / 80 || p.y0 < H / 80 || p.y1 > H - H / 80
            if edge && (p.w < W / 16 || p.h < H / 20) { continue }                                   // the scanner's dark edge
            if p.h > H / 2 && p.w > W / 250 && p.w < W / 16 { continue }                             // the shadow between two pages
            found.append(p)
        }
        // pictures that overlap are one
        var again = true
        while again {
            again = false
            outer: for i in found.indices { for j in found.indices where j > i && found[i].meets(found[j]) {
                let a = found[i], b = found.remove(at: j)
                found[i] = Box(x0: min(a.x0, b.x0), y0: min(a.y0, b.y0), x1: max(a.x1, b.x1), y1: max(a.y1, b.y1)); again = true; break outer
            } }
        }
        return found
    }

    /// a page's pictures: made and traced side by side, drawn in their order
    private func pictures(_ pdf: CGContext, _ all: [(Box, [Line])]) {
        let all = all.filter { $0.0.w > 0 && $0.0.h > 0 }, gate = NSLock()
        var made = [Pic?](repeating: nil, count: all.count)
        DispatchQueue.concurrentPerform(iterations: all.count) { i in
            let p = autoreleasepool { traced(picture(all[i].0, all[i].1), rect(all[i].0)) }
            gate.lock(); made[i] = p; gate.unlock()
        }
        for (i, p) in made.enumerated() { guard let p else { continue }
            let to = rect(all[i].0)
            pictures += 1; if p.ink != nil { flat += 1 }
            if let path = p.path, let c = p.ink {
                vectors += 1
                pdf.saveGState()
                pdf.setFillColor(CGColor(red: Double(c.r) / 255, green: Double(c.g) / 255, blue: Double(c.b) / 255, alpha: 1))
                pdf.addPath(path); pdf.fillPath()
                pdf.restoreGState()
            } else if let cg = p.image { pdf.draw(cg, in: to) }
        }
    }
    private struct Pic { var w: Int, h: Int, out: [UInt8], image: CGImage?, bytes: Int, ink: RGB? = nil, path: CGPath? = nil }          // path: on the page, in points

    /// flat ink = VectorCraft's paths, if they are smaller than the bitmap and lie on the scan's ink
    private func traced(_ pic: Pic, _ to: CGRect) -> Pic {
        var p = pic
        let w = p.w, h = p.h, n = w * h
        guard light, n >= 60 else { return p }
        var l = [UInt8](repeating: 255, count: n), dark: [Int] = []
        for i in 0..<n { l[i] = UInt8(lum((Int(p.out[i * 4]), Int(p.out[i * 4 + 1]), Int(p.out[i * 4 + 2])))); if l[i] < 215 { dark.append(i) } }
        guard dark.count >= 12, dark.count * 10 < n * 9 else { return p }
        // the ink's colour: the middle of its darker half
        let half = dark.map { l[$0] }.sorted()[dark.count / 2]
        func rgb(_ i: Int) -> RGB { (Int(p.out[i * 4]), Int(p.out[i * 4 + 1]), Int(p.out[i * 4 + 2])) }
        var c = middle(dark.filter { l[$0] <= half }.map(rgb))
        // inside = ink with ink all around: there the tone must be the ink's own (pencil and photos are not); a second colour is not flat
        var inside = 0, off = 0, other = 0, second = 0
        for i in dark { let x = i % w, y = i / w
            let a = (255 - Int(l[i])) * 256 / max(1, 255 - lum(c))                                // an edge is ink and paper mixed
            if Int(l[i]) < 170, tint(rgb(i), (255 - (255 - c.r) * a / 256, 255 - (255 - c.g) * a / 256, 255 - (255 - c.b) * a / 256)) > 70 { other += 1 }                          // a JPEG's colour is soft at edges
            guard x > 1, y > 1, x < w - 2, y < h - 2, l[i - 1] < 215, l[i + 1] < 215, l[i - w] < 215, l[i + w] < 215, l[i - 2] < 215, l[i + 2] < 215, l[i - 2 * w] < 215, l[i + 2 * w] < 215 else { continue }
            inside += 1; if abs(Int(l[i]) - lum(c)) > 45 { off += 1 }; if tint(rgb(i), c) > 70 { second += 1 } }
        let log = ProcessInfo.processInfo.environment["MANTRA_TRACE_LOG"]
        func say(_ s: String) { if let log, let f = fopen(log, "a") { fputs("\(w)x\(h) ink \(dark.count) inside \(inside) off \(off) other \(other) bitmap \(p.bytes) \(s)\n", f); fclose(f) } }
        guard other * 6 < dark.count, second * 25 <= inside, off * 5 <= inside || off * 60 <= dark.count else { say("not flat"); return p }
        if max(c.r, c.g, c.b) - min(c.r, c.g, c.b) < 40 { c = lum(c) < 130 ? (0, 0, 0) : (lum(c), lum(c), lum(c)) }
        p.ink = c
        guard Craft.vector != nil else { return p }
        let k = max(1, min(4, Int((600 * ptPerPx / 72).rounded(.up)), Int((24e6 / Double(n)).squareRoot()))), W = w * k, H = h * k
        guard let d = CGDataProvider(data: Data(l) as CFData), let small = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: 0), provider: d, decode: nil, shouldInterpolate: true, intent: .defaultIntent),
              let up = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return p }
        up.interpolationQuality = .high; up.draw(small, in: CGRect(x: 0, y: 0, width: W, height: H))
        guard let big = up.makeImage() else { return p }
        // halfway between ink and paper keeps the lines' weight; thin faint lines break there: then the tone where ink begins
        for t in [min(200, (lum(c) + 255) / 2), 215] {
            guard let path = Craft.trace(big, threshold: t, noise: 2 * k * k) else { say("no trace"); continue }
            let placed = Craft.place(path, to, W, H), size = Craft.bytes(placed) + 60, (kept, strange, weight) = match(path, k, l, w, h, lum(c))
            say("k \(k) at \(t) trace \(size) kept \(kept) strange \(strange) weight \(weight)")
            if kept < 0.985 || strange > 0.01 || weight < 0.8 || weight > 1.25 { continue }                // broken, or fatter than the print: worse
            if size < p.bytes { p.path = placed }
            return p
        }
        return p
    }
    /// how much of the scan's ink has a path within a pixel, how much of the path has no ink within a pixel,
    /// the path's blackness against the scan's (1 = lines as heavy as printed)
    private func match(_ path: CGPath, _ k: Int, _ l: [UInt8], _ w: Int, _ h: Int, _ tone: Int) -> (Double, Double, Double) {
        var v = [UInt8](repeating: 255, count: w * h)
        v.withUnsafeMutableBytes { m in
            guard let c = CGContext(data: m.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
            c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1 / CGFloat(k), y: -1 / CGFloat(k)); c.setFillColor(gray: 0, alpha: 1); c.addPath(path); c.fillPath()
        }
        func near(_ a: [UInt8], _ i: Int, _ t: UInt8) -> Bool { let x = i % w, y = i / w
            for yy in max(0, y - 1)...min(h - 1, y + 1) { for xx in max(0, x - 1)...min(w - 1, x + 1) where a[yy * w + xx] < t { return true } }
            return false }
        var ink = 0, kept = 0, drawn = 0, strange = 0, was = 0, now = 0
        for i in 0..<w * h {
            if l[i] < 245 { was += 255 - Int(l[i]) }
            now += (255 - Int(v[i])) * (255 - tone) / 255
            if l[i] < 205 { ink += 1; if near(v, i, 200) { kept += 1 } }
            if v[i] < 128 { drawn += 1; if !near(l, i, 225) { strange += 1 } }
        }
        return (Double(kept) / Double(max(1, ink)), Double(strange) / Double(max(1, drawn)), Double(now) / Double(max(1, was)))
    }

    private func picture(_ b: Box, _ over: [Line]) -> Pic {
        let w = b.w, h = b.h
        // the paper is white, everything else as much lighter; the text lines lifted out
        let g: RGB = light ? (paper.r * 94 / 100, paper.g * 94 / 100, paper.b * 94 / 100) : (255, 255, 255)   // the paper's grain goes too
        func one(_ v: Int, _ of: Int) -> UInt8 { UInt8(min(255, v * 255 / max(1, of))) }
        func up(_ c: RGB) -> (UInt8, UInt8, UInt8) { (one(c.r, g.r), one(c.g, g.g), one(c.b, g.b)) }
        var out = [UInt8](repeating: 255, count: w * h * 4), ink = 0, soft = 0, tinted = 0
        for y in 0..<h { for x in 0..<w {
            let c = at(b.x0 + x, b.y0 + y), o = (y * w + x) * 4
            let v = up(c); out[o] = v.0; out[o + 1] = v.1; out[o + 2] = v.2
        } }
        for l in over { let v: (UInt8, UInt8, UInt8) = l.onPaper ? (255, 255, 255) : up(l.ground)
            for a in l.areas where a.meets(b) { for y in max(b.y0, a.y0)..<min(b.y1, a.y1) { for x in max(b.x0, a.x0)..<min(b.x1, a.x1) {
            let o = ((y - b.y0) * w + x - b.x0) * 4
            out[o] = v.0; out[o + 1] = v.1; out[o + 2] = v.2
            } } } }
        for a in kept where a.meets(b) { for y in max(b.y0, a.y0)..<min(b.y1, a.y1) { for x in max(b.x0, a.x0)..<min(b.x1, a.x1) {
            let o = ((y - b.y0) * w + x - b.x0) * 4, v = up(at(x, y)); out[o] = v.0; out[o + 1] = v.1; out[o + 2] = v.2
        } } }
        for q in stride(from: 0, to: w * h * 4, by: 8) {
            let c: RGB = (Int(out[q]), Int(out[q + 1]), Int(out[q + 2])), l = lum(c)
            if l < 215 { ink += 1; if l > 110 { soft += 1 } }
            if max(c.r, c.g, c.b) - min(c.r, c.g, c.b) > 32 { tinted += 1 }
        }
        let some = max(1, w * h / 2)
        if light && tinted * 50 < some && ink * 2 < some && soft * 2 < ink {                          // line art: 16 greys, no loss
            let row = (w + 1) / 2
            var four = [UInt8](repeating: 0xff, count: row * h)
            for y in 0..<h { for x in 0..<w {
                let q = (y * w + x) * 4, l = lum((Int(out[q]), Int(out[q + 1]), Int(out[q + 2]))), v = UInt8(l > 230 ? 15 : l * 15 / 230), o = y * row + x / 2
                four[o] = x % 2 == 0 ? (four[o] & 0x0f) | (v << 4) : (four[o] & 0xf0) | v
            } }
            if let d = CGDataProvider(data: Data(four) as CFData), let cg = CGImage(width: w, height: h, bitsPerComponent: 4, bitsPerPixel: 4, bytesPerRow: row, space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGBitmapInfo(rawValue: 0), provider: d, decode: nil, shouldInterpolate: true, intent: .defaultIntent) { return Pic(w: w, h: h, out: out, image: cg, bytes: Craft.packed(Data(four)) + 200) }
        }
        let j = jpeg(out, w, h, rect(b), 0.5)
        return Pic(w: w, h: h, out: out, image: j?.0, bytes: j?.1 ?? 0)
    }

    /// the page as it is, only smaller
    func whole(_ pdf: CGContext) { if let j = jpeg(px, W, H, CGRect(origin: .zero, size: size), 0.35, most: 2000) { pdf.draw(j.0, in: CGRect(origin: .zero, size: size)) } }

    private func jpeg(_ rgba: [UInt8], _ w: Int, _ h: Int, _ to: CGRect, _ quality: Double, most: Double = 1e9) -> (CGImage, Int)? {
        let s = min(1, 200.0 / 72 * Double(to.width) / Double(w), most / Double(max(w, h))), tw = max(1, Int(Double(w) * s)), th = max(1, Int(Double(h) * s))
        let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
        var grey = true
        for q in stride(from: 0, to: rgba.count, by: 44) {
            let r = Int(rgba[q]), g = Int(rgba[q + 1]), b = Int(rgba[q + 2])
            if max(r, max(g, b)) - min(r, min(g, b)) > 24 { grey = false; break }
        }
        guard let d = CGDataProvider(data: Data(rgba) as CFData),
              let cg = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: rgb, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: d, decode: nil, shouldInterpolate: true, intent: .defaultIntent),
              let c = CGContext(data: nil, width: tw, height: th, bitsPerComponent: 8, bytesPerRow: 0, space: grey ? CGColorSpaceCreateDeviceGray() : rgb, bitmapInfo: grey ? CGImageAlphaInfo.none.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        c.interpolationQuality = .high; c.draw(cg, in: CGRect(x: 0, y: 0, width: tw, height: th))
        guard let small = c.makeImage(), let data = NSBitmapImageRep(cgImage: small).representation(using: .jpeg, properties: [.compressionFactor: quality]),
              let p = CGDataProvider(data: data as CFData), let j = CGImage(jpegDataProviderSource: p, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return nil }
        return (j, data.count + 200)                                                              // goes into the PDF as the JPEG it is
    }
}
