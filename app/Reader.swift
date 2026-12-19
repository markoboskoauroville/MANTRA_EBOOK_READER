// Reader.swift: the web view that runs web/ (foliate-js), the mantra:// scheme that serves the page and the book's
// bytes, and the bridge (window.mantraOpen in, webkit.messageHandlers.mantra out). The reading place is kept in
// UserDefaults per file path ("place:<path>" = CFI). The voice (v3) answers on webkit.messageHandlers.speech.
import AppKit
import UniformTypeIdentifiers
import WebKit

final class Reader: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKURLSchemeHandler {
    private(set) var webView: WKWebView!
    var onTitle: ((String) -> Void)?
    var autoRead: String?                         // set by --read: start reading once the book is open (tests)
    private var ready = false
    private var queued: URL?
    private var books: [String: URL] = [:]
    private let d = UserDefaults.standard
    let speech = Speech()                         // v3: the voice of the book (app/Speech.swift)
    static let kinds = ["epub", "mobi", "azw", "azw3", "prc", "fb2", "fbz", "cbz", "pdf"]

    override init() {
        super.init()
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(self, forURLScheme: "mantra")
        c.userContentController.add(self, name: "mantra")
        c.userContentController.addScriptMessageHandler(speech, contentWorld: .page, name: "speech")
        c.mediaTypesRequiringUserActionForPlayback = []
        c.preferences.setValue(true, forKey: "developerExtrasEnabled")
        webView = WKWebView(frame: .zero, configuration: c)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.allowsMagnification = false
    }

    func start() { webView.load(URLRequest(url: URL(string: "mantra://app/index.html")!)) }

    // MARK: open
    func choose() {
        let p = NSOpenPanel()
        p.allowedContentTypes = Reader.kinds.compactMap { UTType(filenameExtension: $0) }
        p.allowsMultipleSelection = false
        if let last = d.string(forKey: "lastFolder") { p.directoryURL = URL(fileURLWithPath: last) }
        guard p.runModal() == .OK, let u = p.url else { return }
        open(u)
    }

    func open(_ url: URL) {
        guard ready else { queued = url; return }
        d.set(url.deletingLastPathComponent().path, forKey: "lastFolder")
        NSDocumentController.shared.noteNewRecentDocumentURL(url)
        let token = UUID().uuidString
        books = [token: url]                      // one book at a time; the old bytes are let go
        let name = url.lastPathComponent
        let src = "mantra://book/\(token)/" + (name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "book")
        let place = d.string(forKey: "place:" + url.path) ?? ""
        let size = d.integer(forKey: "fontSize")
        webView.callAsyncJavaScript("return await window.mantraOpen(src, name, key, place, size)",
                                    arguments: ["src": src, "name": name, "key": url.path, "place": place, "size": size],
                                    in: nil, in: .page) { [weak self] r in
            if case .failure(let e) = r { NSLog("[Reader] open failed: \(e)") }
            if let self, let eng = self.autoRead {
                self.autoRead = nil
                self.webView.callAsyncJavaScript("window.mantraRead?.start(e)", arguments: ["e": eng], in: nil, in: .page, completionHandler: nil)
            }
        }
        onTitle?(url.deletingPathExtension().lastPathComponent)
    }

    func font(_ step: Int) { js("window.mantraFont(\(step))") }
    func js(_ s: String) { webView.evaluateJavaScript(s, completionHandler: nil) }

    // MARK: messages from the page
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let b = m.body as? [String: Any], let type = b["type"] as? String else { return }
        switch type {
        case "ready":
            ready = true
            if let q = queued { queued = nil; open(q) }
        case "open": choose()
        case "link":
            if let h = b["href"] as? String, let u = URL(string: h), ["http", "https", "mailto"].contains(u.scheme ?? "") { NSWorkspace.shared.open(u) }
        case "place":
            if let k = b["key"] as? String, let cfi = b["cfi"] as? String, !k.isEmpty { d.set(cfi, forKey: "place:" + k) }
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
