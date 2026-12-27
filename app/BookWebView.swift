// BookWebView.swift (v51, ER3): the menu's Copy and Select All mean the book (web/select.js): plain text in reading order, the page
// shown. Without it a page picture was copied one word a line, and Select All took the whole chapter. Cut and Paste stay the engine's.
import AppKit
import WebKit

final class BookWebView: WKWebView {
    @objc(copy:) func copySelection(_ sender: Any?) { copyText { _ in } }
    override func selectAll(_ sender: Any?) { evaluateJavaScript("window.mantraDoor && window.mantraDoor.selectPage()", completionHandler: nil) }

    /// the text now on the pasteboard, nil when nothing was selected (the pasteboard is then left alone)
    func copyText(_ done: @escaping (String?) -> Void) {
        evaluateJavaScript("!!(window.mantraDoor && window.mantraDoor.canCopyPages())") { r, _ in
            if (r as? Bool) == true { self.copyPages { done($0["text"] as? String) } } else { self.copySelected(done) }
        }
    }
    /// v52 (ER3b): the text of the pages selected in the drawer. A scan's pages may first go through the OCR: what he copies
    /// elsewhere in the meantime stays on the pasteboard.
    func copyPages(_ done: @escaping ([String: Any]) -> Void) {
        let pb = NSPasteboard.general, before = pb.changeCount
        callAsyncJavaScript("return await window.mantraDoor.pagesText()", arguments: [:], in: nil, in: .page) { r in
            guard case .success(let v) = r, let a = v as? [String: Any] else { return done(["ok": false, "message": "no book is open"]) }
            guard a["ok"] as? Bool == true, let t = a["text"] as? String else { return done(a) }
            let free = pb.changeCount == before
            if free { pb.clearContents(); pb.setString(t, forType: .string) }
            let line = free ? (a["line"] as? String ?? "") : "not copied: you copied something else"
            self.callAsyncJavaScript("window.mantraDoor.pagesSay(t)", arguments: ["t": line], in: nil, in: .page, completionHandler: nil)
            done(free ? a : ["ok": false, "message": line])
        }
    }
    private func copySelected(_ done: @escaping (String?) -> Void) {
        evaluateJavaScript("window.mantraDoor ? window.mantraDoor.selected().text : ''") { r, _ in
            guard let t = r as? String, !t.isEmpty else { return done(nil) }
            NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t, forType: .string)
            done(t)
        }
    }
}
