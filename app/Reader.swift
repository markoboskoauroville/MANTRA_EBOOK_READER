// Reader.swift: the web view that runs web/ (foliate-js), the mantra:// scheme that serves the page and the book's
// bytes, and the bridge (window.mantraOpen in, webkit.messageHandlers.mantra out). The reading place is kept in
// UserDefaults per file path ("place:<path>" = CFI). The voice (v3) answers on webkit.messageHandlers.speech.
// v4: a scanned book (app/Scan.swift) opens through window.mantraOpenScan; its page pictures are mantra://scan/<token>/<i>.jpg
// and its pages as recognised answer on webkit.messageHandlers.scan. Its place is "place:<path>|page" or "|text".
import AppKit
import UniformTypeIdentifiers
import WebKit

final class Reader: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKURLSchemeHandler {
    private(set) var webView: BookWebView!
    var onTitle: ((String) -> Void)?
    var onDragBar: (([String: Any]) -> Void)?
    var onFullScreen: ((Bool) -> Void)?                  // v26: the page asks for full screen on / off
    var autoRead: String?                         // set by --read: start reading once the book is open (tests)
    private var ready = false
    private var queued: URL?
    private var books: [String: URL] = [:]
    private let d = UserDefaults.standard
    let speech = Speech()                         // v3: the voice of the book (app/Speech.swift)
    let scan = Scan()                             // v4: scanned books (app/Scan.swift)
    static let kinds = ["epub", "mobi", "azw", "azw3", "prc", "fb2", "fbz", "cbz", "pdf", "zip"] + Scan.pictureKinds

    override init() {
        super.init()
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(self, forURLScheme: "mantra")
        c.userContentController.add(self, name: "mantra")
        c.userContentController.addScriptMessageHandler(speech, contentWorld: .page, name: "speech")
        c.userContentController.addScriptMessageHandler(scan, contentWorld: .page, name: "scan")
        c.userContentController.addScriptMessageHandler(NativeAudio.shared, contentWorld: .page, name: "audio")   // v9: sound out on the chosen device
        c.mediaTypesRequiringUserActionForPlayback = []
        c.preferences.setValue(true, forKey: "developerExtrasEnabled")
        webView = BookWebView(frame: .zero, configuration: c)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.allowsMagnification = false
        scan.webView = webView
        NativeAudio.shared.webView = webView
    }

    func start() { webView.load(URLRequest(url: URL(string: "mantra://app/index.html")!)) }

    // MARK: open
    func choose() {
        let p = NSOpenPanel()
        p.allowedContentTypes = Reader.kinds.compactMap { UTType(filenameExtension: $0) } + [.folder]
        p.canChooseDirectories = true            // v4: a folder of scanned page pictures is a book
        p.allowsMultipleSelection = false
        if let last = d.string(forKey: "lastFolder") { p.directoryURL = URL(fileURLWithPath: last) }
        guard p.runModal() == .OK, let u = p.url else { return }
        open(u)
    }

    func open(_ url: URL) {
        guard ready else { queued = url; return }
        d.set(url.deletingLastPathComponent().path, forKey: "lastFolder")
        d.set(url.path, forKey: "lastBook")       // v34: the app opens this book again at start, on its saved page
        if let n = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int { d.set(n, forKey: "lastBookSize") }
        NSDocumentController.shared.noteNewRecentDocumentURL(url)
        let token = UUID().uuidString
        let name = url.lastPathComponent
        let size = d.integer(forKey: "fontSize")
        onTitle?(url.deletingPathExtension().lastPathComponent)
        // v4: a scanned PDF, a folder or zip of page pictures: recognised by the Mac's OCR, shown as the page itself
        if Scan.isScan(url), let info = scan.open(url, token: token) {
            books = [:]
            run("return await window.mantraOpenScan(info, size)", ["info": info, "size": size])
            return
        }
        scan.close(); scan.plain = url            // v52: the pictures and texts of its pages, for the drawer
        books = [token: url]                      // one book at a time; the old bytes are let go
        let src = "mantra://book/\(token)/" + (name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "book")
        // v35: the place is kept by path AND by the file's size, so a renamed or moved book still opens on its page
        let place = Reader.sizeKey(url.path).flatMap { d.string(forKey: $0) } ?? d.string(forKey: "place:" + url.path) ?? ""
        run("return await window.mantraOpen(src, name, key, place, size)",
            ["src": src, "name": name, "key": url.path, "place": place, "size": size])
    }

    private func run(_ code: String, _ args: [String: Any]) {
        webView.callAsyncJavaScript(code, arguments: args, in: nil, in: .page) { [weak self] r in
            if case .failure(let e) = r { NSLog("[Reader] open failed: \(e)") }
            if let self, let eng = self.autoRead {
                self.autoRead = nil
                self.webView.callAsyncJavaScript("window.mantraRead?.start(e)", arguments: ["e": eng], in: nil, in: .page, completionHandler: nil)
            }
        }
    }

    // v35: "size:<bytes>" (+ "|page" / "|text" for a scan) for a book file; nil for a folder or a missing file
    static func sizeKey(_ key: String) -> String? {
        let parts = key.split(separator: "|", maxSplits: 1).map(String.init)
        guard let a = try? FileManager.default.attributesOfItem(atPath: parts[0]), (a[.type] as? FileAttributeType) == .typeRegular,
              let n = a[.size] as? Int, n > 0 else { return nil }
        return "size:\(n)" + (parts.count > 1 ? "|" + parts[1] : "")
    }

    // v35: the last book, found again when it was renamed in its folder (same size)
    static func lastBook() -> URL? {
        let d = UserDefaults.standard
        guard let p = d.string(forKey: "lastBook") else { return nil }
        if FileManager.default.fileExists(atPath: p) { return URL(fileURLWithPath: p) }
        let n = d.integer(forKey: "lastBookSize"), dir = (p as NSString).deletingLastPathComponent
        guard n > 0, let names = try? FileManager.default.contentsOfDirectory(atPath: dir) else { return nil }
        for f in names {
            let q = (dir as NSString).appendingPathComponent(f)
            if let a = try? FileManager.default.attributesOfItem(atPath: q), (a[.size] as? Int) == n { return URL(fileURLWithPath: q) }
        }
        return nil
    }

    func font(_ step: Int) { js("window.mantraFont(\(step))") }
    func js(_ s: String) { webView.evaluateJavaScript(s, completionHandler: nil) }

    // MARK: messages from the page
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let b = m.body as? [String: Any], let type = b["type"] as? String else { return }
        switch type {
        case "ready":
            ready = true
            js("window.mantraDoubleMs = \(Int(NSEvent.doubleClickInterval * 1000))")   // v26: the Mac's double-click time
            if let q = queued { queued = nil; open(q) }
        case "open": choose()
        case "dragbar": onDragBar?(b)
        case "fullscreen": onFullScreen?((b["on"] as? Bool) ?? true)
        case "exportStop": Export.shared.stop()               // v53
        case "exportShow": if let p = Export.shared.state["path"] as? String { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) }
        case "copyPages": webView.copyPages { _ in }          // v52: the drawer's right click
        case "link":
            if let h = b["href"] as? String, let u = URL(string: h), ["http", "https", "mailto"].contains(u.scheme ?? "") { NSWorkspace.shared.open(u) }
        case "place":
            if let k = b["key"] as? String, let cfi = b["cfi"] as? String, !k.isEmpty {
                d.set(cfi, forKey: "place:" + k)
                if let sk = Reader.sizeKey(k) { d.set(cfi, forKey: sk) }   // v35
            }
        case "font":
            if let s = b["size"] as? Int { d.set(s, forKey: "fontSize") }
        default: break
        }
    }

    // links in a book open in the browser, never inside the reader
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler h: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, ["http", "https", "mailto"].contains(u.scheme ?? "") {
            NSWorkspace.shared.open(u); h(.cancel); return
        }
        h(.allow)
    }

    // MARK: mantra:// (app/<file> from Resources/web, book/<token>/<name> from the opened file)
    func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let host = url.host else { return fail(task) }
        var parts = url.pathComponents.filter { $0 != "/" }
        if host == "scan", parts.count == 2 {           // v4: a scanned page's picture
            guard let data = scan.jpeg(token: parts[0], name: parts[1]) else { return fail(task) }
            let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                    headerFields: ["Content-Type": "image/jpeg", "Content-Length": String(data.count),
                                                   "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"])!
            task.didReceive(r); task.didReceive(data); task.didFinish()
            return
        }
        var file: URL?
        if host == "app", let web = Bundle.main.resourceURL?.appendingPathComponent("web") {
            let f = web.appendingPathComponent(parts.joined(separator: "/")).standardizedFileURL
            if f.path.hasPrefix(web.standardizedFileURL.path) { file = f }
        } else if host == "book", !parts.isEmpty {
            file = books[parts.removeFirst()]
        }
        guard let f = file, let data = try? Data(contentsOf: f, options: .mappedIfSafe) else { return fail(task) }
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                headerFields: ["Content-Type": Reader.mime(f.pathExtension), "Content-Length": String(data.count),
                                               "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"])!
        task.didReceive(r)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {}

    private func fail(_ t: WKURLSchemeTask) {
        let r = HTTPURLResponse(url: t.request.url ?? URL(string: "mantra://x")!, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!
        t.didReceive(r); t.didReceive(Data()); t.didFinish()
    }

    static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "epub": return "application/epub+zip"
        case "pdf": return "application/pdf"
        case "cbz", "fbz": return "application/zip"
        case "wasm": return "application/wasm"
        default: return "application/octet-stream"
        }
    }
}
