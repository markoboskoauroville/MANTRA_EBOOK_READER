// BookWebView.swift (v51, ER3): the menu's Copy and Select All mean the book (web/select.js): plain text in reading order, the page
// shown. Without it a page picture was copied one word a line, and Select All took the whole chapter. Cut and Paste stay the engine's.
import AppKit
import WebKit

final class BookWebView: WKWebView {
    @objc(copy:) func copySelection(_ sender: Any?) { copyText { _ in } }
    override func selectAll(_ sender: Any?) { evaluateJavaScript("window.mantraDoor && window.mantraDoor.selectPage()", completionHandler: nil) }

    /// the text now on the pasteboard, nil when nothing was selected (the pasteboard is then left alone)
    func copyText(_ done: @escaping (String?) -> Void) {
        evaluateJavaScript("window.mantraDoor ? window.mantraDoor.selected().text : ''") { r, _ in
            guard let t = r as? String, !t.isEmpty else { return done(nil) }
            NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t, forType: .string)
            done(t)
        }
    }
}
