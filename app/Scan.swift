// Scan.swift (v4): scanned books. Marko, 19.12.2026: "make my ebook reader available for reading scanned books ... use some
// kind of OCR ... I know MacBook Pro has something already built in." That is Apple's Vision (the engine of Live Text): on
// the Mac, free, no network. VNRecognizeTextRequest, accurate, language correction on, the language found automatically or
// the one chosen for the book in Settings.
// What opens as a scan: a PDF whose pages have no text layer (a page that HAS a real text layer keeps it: its word boxes come
// from PDFKit), a folder of page pictures, a zip of them, or one picture.
// Each page: rendered to a picture (mantra://scan/<token>/<i>.jpg, served by Reader.swift) and recognised into
// { w, h, src, lines: [{ t, x, y, w, h, words: [{ t, x, y, w, h }] }] } in that picture's pixels, top-left origin, cached as
// JSON beside the audio cache (~/Library/Caches/<bundle id>/scan/<book>/<language>/<i>.json): a book is recognised once.
// Two workers in the background: the page asked for and the next two first, then the rest in order from the open page.
// The page (web/scan.js) does the reading order, the running headers and the hyphens.
import AppKit
import CryptoKit
import PDFKit
import Vision
import WebKit

final class ScanBook {
    static let height: CGFloat = 2000          // a PDF page is rendered this many pixels high (about 240 dpi for a book)
    let url: URL
    let token: String
    let lang: String
    let dir: URL
    private(set) var count = 0
    private var pdf: PDFDocument?
    private var images: [URL] = []
    private let pdfLock = NSLock()            // PDFKit is not made for two threads at once
    private let cond = NSCondition()
    private var done = Set<Int>()
    private var busy = Set<Int>()
    private var want: [Int] = []
    private var order: [Int] = []
    private var cursor = 0
    private var stopped = false
    var onProgress: ((Int, Int) -> Void)?

    init?(url: URL, token: String, lang: String, cacheRoot: URL) {
        self.url = url
        self.token = token
        self.lang = lang
        let bookDir = cacheRoot.appendingPathComponent(String(Scan.hash(url.path).prefix(16)))
        dir = bookDir.appendingPathComponent(lang)
        var isDir: ObjCBool = false
        _ = FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir)
        let ext = url.pathExtension.lowercased()
        if isDir.boolValue {
            images = Scan.pictures(in: url)
        } else if ext == "zip" || ext == "cbz" {        // v52: a comic's pages, for the drawer
            let out = bookDir.appendingPathComponent("pages")
            if Scan.pictures(in: out).isEmpty {
                try? FileManager.default.removeItem(at: out)
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
                p.arguments = ["-x", "-k", url.path, out.path]
                try? p.run()
                p.waitUntilExit()
            }
            images = Scan.pictures(in: out)
        } else if ext == "pdf" {
            pdf = PDFDocument(url: url)
        } else {
            images = [url]
        }
        count = pdf?.pageCount ?? images.count
        if count == 0 { return nil }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        for i in 0..<count where FileManager.default.fileExists(atPath: file(i).path) { done.insert(i) }
    }

    func file(_ i: Int) -> URL { dir.appendingPathComponent("\(i).json") }

    var doneCount: Int { cond.lock(); defer { cond.unlock() }; return done.count }

    func start(from first: Int, workers: Int = 2) {
        cond.lock()
        let f = max(0, min(count - 1, first))
        order = Array(f..<count) + Array(0..<f)
        cursor = 0
        cond.unlock()
        for _ in 0..<workers { Thread.detachNewThread { [weak self] in self?.work() } }
    }

    func stop() { cond.lock(); stopped = true; cond.broadcast(); cond.unlock() }

    private func work() {
        while true {
            cond.lock()
            var next: Int?
            while next == nil && !stopped {
                while let w = want.first, done.contains(w) || busy.contains(w) { want.removeFirst() }
                if !want.isEmpty { next = want.removeFirst(); break }
                while cursor < order.count, done.contains(order[cursor]) || busy.contains(order[cursor]) { cursor += 1 }
                if cursor < order.count { next = order[cursor]; cursor += 1; break }
                cond.wait()
            }
            guard !stopped, let i = next else { cond.unlock(); return }
            busy.insert(i)
            cond.unlock()
            autoreleasepool { recognise(i) }
            cond.lock()
            busy.remove(i)
            done.insert(i)
            let n = done.count
            cond.broadcast()
            cond.unlock()
            onProgress?(n, count)
        }
    }

    /// The page as JSON. wait = put it first in line and wait for it; otherwise nil when it is not recognised yet.
    func page(_ i: Int, wait: Bool) -> Data? {
        guard i >= 0, i < count else { return nil }
        cond.lock()
        if !done.contains(i) {
            if !wait { cond.unlock(); return nil }
            let first = [i, i + 1, i + 2].filter { $0 < count && !done.contains($0) }
            want.removeAll { first.contains($0) }
            want.insert(contentsOf: first, at: 0)
            cond.broadcast()
            while !done.contains(i) && !stopped { cond.wait() }
        }
        cond.unlock()
        return try? Data(contentsOf: file(i))
    }

    // MARK: the page picture
    func picture(_ i: Int, height: CGFloat = ScanBook.height) -> CGImage? {
        guard i >= 0, i < count else { return nil }
        if let pdf {
            pdfLock.lock(); defer { pdfLock.unlock() }
            guard let page = pdf.page(at: i) else { return nil }
            let b = page.bounds(for: .cropBox)
            let turned = abs(page.rotation) % 180 == 90
            let pw = turned ? b.height : b.width, ph = turned ? b.width : b.height
            guard pw > 0, ph > 0 else { return nil }
            let img = page.thumbnail(of: NSSize(width: (pw * height / ph).rounded(), height: height), for: .cropBox)
            return img.cgImage(forProposedRect: nil, context: nil, hints: nil)
        }
        guard let src = CGImageSourceCreateWithURL(images[i] as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                     kCGImageSourceCreateThumbnailWithTransform: true,      // a phone photo the right way up
                                     kCGImageSourceThumbnailMaxPixelSize: 2600]
        return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
    }

    // MARK: v53 (ER5a): for the small PDF (app/Export.swift)
    /// the page as sharp as it was scanned (never over 3600 pixels high) and its size in points
    func sharp(_ i: Int) -> (CGImage, CGSize)? {
        if let pdf {
            pdfLock.lock()
            guard let page = pdf.page(at: i) else { pdfLock.unlock(); return nil }
            let b = page.bounds(for: .cropBox), turned = abs(page.rotation) % 180 == 90
            let size = turned ? CGSize(width: b.height, height: b.width) : b.size
            var most = 0                                      // the longest side of a picture on the page, in pixels
            var res: CGPDFDictionaryRef?, x: CGPDFDictionaryRef?
            if let d = page.pageRef?.dictionary, CGPDFDictionaryGetDictionary(d, "Resources", &res), let res, CGPDFDictionaryGetDictionary(res, "XObject", &x), let x {
                CGPDFDictionaryApplyBlock(x, { _, o, _ in
                    var s: CGPDFStreamRef?, w = 0, h = 0
                    if CGPDFObjectGetValue(o, .stream, &s), let s, let d = CGPDFStreamGetDictionary(s), CGPDFDictionaryGetInteger(d, "Width", &w), CGPDFDictionaryGetInteger(d, "Height", &h) { most = max(most, w, h) }
                    return true
                }, nil)
            }
            pdfLock.unlock()
            guard size.width > 0, size.height > 0 else { return nil }
            let own = CGFloat(most) * size.height / max(size.width, size.height)
            return picture(i, height: most == 0 ? ScanBook.height : min(3600, max(1200, own))).map { ($0, size) }
        }
        guard i < images.count, let src = CGImageSourceCreateWithURL(images[i] as CFURL, nil), let cg = picture(i) else { return nil }
        let dpi = ((CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any])?[kCGImagePropertyDPIWidth] as? NSNumber)?.doubleValue ?? 0
        let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any], long = max((p?[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue ?? 0, (p?[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue ?? 0)
        // a picture knows its size in points only when it knows its dpi; else its long side is an A4 page's
        let pt = (dpi > 72 && long > 0 ? long * 72 / dpi : 842) / Double(max(cg.width, cg.height))
        return (cg, CGSize(width: Double(cg.width) * pt, height: Double(cg.height) * pt))
    }
    /// a page as recognised (now, when it was not yet). sure = with the OCR's confidence, which pages kept before v53 lack
    func recognised(_ i: Int, sure: Bool = false) -> [String: Any] {
        func kept() -> [String: Any]? { (try? Data(contentsOf: file(i))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
        if let k = kept(), !sure || k["src"] as? String != "ocr" || (k["lines"] as? [[String: Any]] ?? []).allSatisfy({ $0["c"] != nil }) { return k }
        autoreleasepool { recognise(i) }
        return kept() ?? [:]
    }
    var bytes: Int {
        let own = Export.size(url)
        return images.isEmpty || !url.hasDirectoryPath ? own : images.reduce(0) { $0 + Export.size($1) }
    }

    func jpeg(_ i: Int) -> Data? {
        guard let cg = picture(i) else { return nil }
        return NSBitmapImageRep(cgImage: cg).representation(using: .jpeg, properties: [.compressionFactor: 0.82])
    }

    // MARK: v52 (ER3b): the drawer of page pictures
    private lazy var small: PDFDocument? = pdf == nil ? nil : PDFDocument(url: url)     // its own copy: never waits for the OCR's
    private let smallLock = NSLock()
    /// a small picture of page i as a data address
    func thumb(_ i: Int) -> String? {
        guard i >= 0, i < count else { return nil }
        var cg: CGImage?
        if pdf != nil {
            smallLock.lock(); defer { smallLock.unlock() }
            cg = small?.page(at: i)?.thumbnail(of: NSSize(width: 336, height: 336), for: .cropBox).cgImage(forProposedRect: nil, context: nil, hints: nil)
        } else if let src = CGImageSourceCreateWithURL(images[i] as CFURL, nil) {
            cg = CGImageSourceCreateThumbnailAtIndex(src, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                                              kCGImageSourceThumbnailMaxPixelSize: 336] as [CFString: Any] as CFDictionary)
        }
        guard let cg, let d = NSBitmapImageRep(cgImage: cg).representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else { return nil }
        return "data:image/jpeg;base64," + d.base64EncodedString()
    }
    /// a page of a book that is not open as a scan: { text } as the PDF has it, or { page } from the OCR (kept, as every scan)
    func plainText(_ i: Int) -> [String: Any] {
        guard i >= 0, i < count else { return [:] }
        if pdf != nil {
            smallLock.lock(); let t = small?.page(at: i)?.string ?? ""; smallLock.unlock()
            if t.trimmingCharacters(in: .whitespacesAndNewlines).count >= 20 { return ["text": t] }
        }
        if !FileManager.default.fileExists(atPath: file(i).path) { autoreleasepool { recognise(i) } }
        guard let d = try? Data(contentsOf: file(i)), let j = try? JSONSerialization.jsonObject(with: d) else { return [:] }
        return ["page": j]
    }

    // MARK: recognising one page
    private func recognise(_ i: Int) {
        var out: [String: Any]
        if let t = textLayer(i) { out = t }
        else if let cg = picture(i) { out = ScanBook.ocr(cg, lang: lang) }
        else { out = ["w": 1000, "h": 1400, "src": "none", "lines": [Any]()] }
        if let d = try? JSONSerialization.data(withJSONObject: out) { try? d.write(to: file(i), options: .atomic) }
    }

    /// A PDF page with real text keeps it: every word's box from PDFKit, in the same pixels as the rendered picture.
    private func textLayer(_ i: Int) -> [String: Any]? {
        guard let pdf else { return nil }
        pdfLock.lock(); defer { pdfLock.unlock() }
        guard let page = pdf.page(at: i), page.rotation % 360 == 0, let str = page.string,
              str.trimmingCharacters(in: .whitespacesAndNewlines).count >= 20 else { return nil }
        let b = page.bounds(for: .cropBox)
        guard b.height > 0 else { return nil }
        let s = Double(ScanBook.height / b.height)
        let ns = str as NSString
        var lines: [[String: Any]] = []
        var cur: [[String: Any]] = []
        var box = CGRect.null
        var lastEnd = 0
        func flush() {
            guard !cur.isEmpty else { return }
            lines.append(["t": cur.compactMap { $0["t"] as? String }.joined(separator: " "),
                          "x": r1(box.minX), "y": r1(box.minY), "w": r1(box.width), "h": r1(box.height), "words": cur])
            cur = []
            box = .null
        }
        let re = try! NSRegularExpression(pattern: "\\S+")
        for m in re.matches(in: str, range: NSRange(location: 0, length: ns.length)) {
            guard let sel = page.selection(for: m.range) else { continue }
            let r = sel.bounds(for: page)
            guard r.width > 0, r.height > 0 else { continue }
            let w = CGRect(x: Double(r.minX - b.minX) * s, y: Double(b.maxY - r.maxY) * s,
                           width: Double(r.width) * s, height: Double(r.height) * s)
            let between = ns.substring(with: NSRange(location: lastEnd, length: m.range.location - lastEnd))
            if !cur.isEmpty && (between.contains("\n") || between.contains("\r")
                                || abs(w.midY - box.midY) > max(w.height, box.height) * 0.6) { flush() }
            cur.append(["t": ns.substring(with: m.range), "x": r1(w.minX), "y": r1(w.minY), "w": r1(w.width), "h": r1(w.height)])
            box = box.union(w)
            lastEnd = m.range.location + m.range.length
        }
        flush()
        return ["w": r1(Double(b.width) * s), "h": Double(ScanBook.height), "src": "text", "lines": lines]
    }

    /// Vision: every line with its box, and every word of it with its own box.
    static func ocr(_ cg: CGImage, lang: String) -> [String: Any] {
        let W = Double(cg.width), H = Double(cg.height)
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = true
        if lang == "auto" { req.automaticallyDetectsLanguage = true } else { req.recognitionLanguages = [lang] }
        try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
        func box(_ r: CGRect) -> [String: Any] {
            ["x": r1(Double(r.minX) * W), "y": r1((1 - Double(r.maxY)) * H), "w": r1(Double(r.width) * W), "h": r1(Double(r.height) * H)]
        }
        let re = try! NSRegularExpression(pattern: "\\S+")
        var lines: [[String: Any]] = []
        for o in req.results ?? [] {
            guard let c = o.topCandidates(1).first else { continue }
            let s = c.string
            var words: [[String: Any]] = []
            for m in re.matches(in: s, range: NSRange(s.startIndex..., in: s)) {
                guard let rg = Range(m.range, in: s), let bb = try? c.boundingBox(for: rg) else { continue }
                var w = box(bb.boundingBox)
                w["t"] = String(s[rg])
                words.append(w)
            }
            if words.isEmpty { continue }
            var l = box(o.boundingBox)
            l["t"] = s
            l["c"] = r1(Double(c.confidence))          // v53
            l["words"] = words
            lines.append(l)
        }
        return ["w": W, "h": H, "src": "ocr", "lines": lines]
    }
}

private func r1(_ v: Double) -> Double { (v * 10).rounded() / 10 }

final class Scan: NSObject, WKScriptMessageHandlerWithReply {
    static let pictureKinds = ["jpg", "jpeg", "png", "tif", "tiff", "heic", "bmp", "gif", "webp"]
    /// languages asked for that the Mac's OCR does not offer: the app says so plainly (Tesseract only later, if needed)
    static let unsupported = ["Croatian", "Sanskrit (Devanagari)", "Hindi (Devanagari)"]
    static let languages: [String] = (try? VNRecognizeTextRequest().supportedRecognitionLanguages()) ?? []

    private(set) var book: ScanBook?
    weak var webView: WKWebView?
    private let d = UserDefaults.standard

    var cacheRoot: URL {
        let id = Bundle.main.bundleIdentifier ?? "community.auroville.ebookreader"
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Caches/\(id)/scan")
    }

    static func hash(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined() }

    static func pictures(in folder: URL) -> [URL] {
        guard let e = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil,
                                                     options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { return [] }
        var out: [URL] = []
        for case let f as URL in e where !f.path.contains("/__MACOSX") && pictureKinds.contains(f.pathExtension.lowercased()) { out.append(f) }
        return out.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
    }

    /// A scan: a folder or zip of pictures, one picture, or a PDF where a third of the pages (12 looked at, spread over the
    /// book) have no text. A PDF with text everywhere stays with foliate-js as before.
    static func isScan(_ url: URL) -> Bool {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else { return false }
        if isDir.boolValue { return !pictures(in: url).isEmpty }
        let e = url.pathExtension.lowercased()
        if e == "zip" || pictureKinds.contains(e) { return true }
        guard e == "pdf", let pdf = PDFDocument(url: url), pdf.pageCount > 0 else { return false }
        let n = pdf.pageCount, k = min(n, 12)
        var empty = 0
        for j in 0..<k {
            let i = k == 1 ? 0 : j * (n - 1) / (k - 1)
            if (pdf.page(at: i)?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).count < 20 { empty += 1 }
        }
        return empty * 3 >= k
    }

    /// The section index in a saved place (epubcfi(/6/<2(i+1)>...)), to start the OCR there.
    static func pageOf(_ cfi: String) -> Int? {
        guard let r = cfi.range(of: #"epubcfi\(/6/(\d+)"#, options: .regularExpression) else { return nil }
        let n = Int(cfi[r].dropFirst("epubcfi(/6/".count)) ?? 2
        return max(0, n / 2 - 1)
    }

    func open(_ url: URL, token: String) -> [String: Any]? {
        close()
        let lang = d.string(forKey: "ocrLang:" + url.path) ?? "auto"
        guard let b = ScanBook(url: url, token: token, lang: lang, cacheRoot: cacheRoot) else { return nil }
        book = b
        let view = d.string(forKey: "scanView:" + url.path) ?? "page"
        let place = d.string(forKey: "place:" + url.path + "|" + view) ?? ""
        b.onProgress = { [weak self] n, total in DispatchQueue.main.async { self?.progress(n, total) } }
        b.start(from: Scan.pageOf(place) ?? 0)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.progress(b.doneCount, b.count) }
        return ["token": token, "name": url.lastPathComponent, "key": url.path, "count": b.count,
                "base": "mantra://scan/\(token)/", "view": view, "lang": lang, "langs": Scan.languages,
                "unsupported": Scan.unsupported, "place": place]
    }

    func close() { book?.stop(); book = nil; plain = nil }

    // v52 (ER3b): a PDF with text or a comic, which foliate-js shows, opened here too the first time the drawer asks for it
    var plain: URL? { didSet { sideLock.lock(); side = nil; sideLock.unlock() } }
    private var side: ScanBook?
    private let sideLock = NSLock()
    private func pagesBook(_ url: URL?, _ open: ScanBook?) -> ScanBook? {
        if let open { return open }
        guard let url, ["pdf", "cbz"].contains(url.pathExtension.lowercased()) else { return nil }
        sideLock.lock(); defer { sideLock.unlock() }
        if side?.url != url { side = ScanBook(url: url, token: "", lang: d.string(forKey: "ocrLang:" + url.path) ?? "auto", cacheRoot: cacheRoot) }
        return side
    }

    private func progress(_ n: Int, _ total: Int) {
        guard book != nil else { return }
        webView?.evaluateJavaScript("window.mantraScanProgress?.(\(n), \(total))", completionHandler: nil)
    }

    /// mantra://scan/<token>/<i>.jpg
    func jpeg(token: String, name: String) -> Data? {
        guard let b = book, b.token == token, let i = Int((name as NSString).deletingPathExtension) else { return nil }
        return b.jpeg(i)
    }

    // MARK: the page asks
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = m.body as? [String: Any], let type = body["type"] as? String else { return replyHandler(nil, "bad message") }
        let reply: ([String: Any]) -> Void = { r in DispatchQueue.main.async { replyHandler(r, nil) } }
        let i = (body["i"] as? NSNumber)?.intValue ?? -1
        if ["pagesInfo", "thumb", "pageText"].contains(type) {        // v52
            let url = plain, open = book
            return DispatchQueue.global(qos: .userInitiated).async {
                guard let b = self.pagesBook(url, open) else { return reply([:]) }
                reply(type == "pagesInfo" ? ["count": b.count] : type == "thumb" ? (b.thumb(i).map { ["src": $0] } ?? [:]) : b.plainText(i))
            }
        }
        guard let b = book else { return reply([:]) }
        switch type {
        case "page", "peek":
            DispatchQueue.global(qos: .userInitiated).async {
                guard let data = b.page(i, wait: type == "page"),
                      let j = try? JSONSerialization.jsonObject(with: data) else { return reply(["page": NSNull()]) }
                reply(["page": j])
            }
        case "view":
            let v = (body["view"] as? String) == "text" ? "text" : "page"
            d.set(v, forKey: "scanView:" + b.url.path)
            reply(["place": d.string(forKey: "place:" + b.url.path + "|" + v) ?? ""])
        case "setLang":
            let l = (body["lang"] as? String) ?? "auto"
            d.set(l == "auto" || Scan.languages.contains(l) ? l : "auto", forKey: "ocrLang:" + b.url.path)
            reply(["info": open(b.url, token: b.token) ?? [:]])
        default:
            replyHandler(nil, "unknown \(type)")
        }
    }
}
