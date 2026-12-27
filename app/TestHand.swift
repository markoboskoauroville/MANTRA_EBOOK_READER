// TestHand.swift (v51, ER3): a test copy's own hand. Real mouse events and menu keys given straight to this window's web view, so a
// test presses, drags and copies without the Mac's pointer or keyboard (he may be using them). Only in a test copy (Door.swift).
import AppKit
import WebKit

enum TestHand {
    /// {points: [[x, y], ...] from the window's top-left, clicks?, right?, mods? [command, shift], pasteboard? (what it copied comes back)}: press at the first, drag through the rest, release at the last
    static func mouse(_ web: WKWebView, _ a: [String: Any], _ done: @escaping ([String: Any]) -> Void) {
        let pts = (a["points"] as? [[NSNumber]] ?? []).filter { $0.count == 2 }.map { NSPoint(x: $0[0].doubleValue, y: $0[1].doubleValue) }
        if a["pasteboard"] as? Bool == true { var b = a; b["pasteboard"] = nil; return hold(secs: 4, done) { end in mouse(web, b, end) } }
        var mods: NSEvent.ModifierFlags = []
        for m in a["mods"] as? [String] ?? [] { if m == "command" { mods.insert(.command) } else if m == "shift" { mods.insert(.shift) } }
        guard let win = web.window, let first = pts.first, let last = pts.last else { return done(["ok": false, "message": "points are required"]) }
        let right = (a["right"] as? Bool) ?? false, clicks = (a["clicks"] as? NSNumber)?.intValue ?? 1
        func send(_ t: NSEvent.EventType, _ p: NSPoint) {
            let at = NSPoint(x: p.x, y: web.bounds.height - p.y)
            guard let e = NSEvent.mouseEvent(with: t, location: web.convert(web.isFlipped ? p : at, to: nil), modifierFlags: mods, timestamp: ProcessInfo.processInfo.systemUptime,
                                             windowNumber: win.windowNumber, context: nil, eventNumber: 0, clickCount: clicks, pressure: 1) else { return }
            switch t {
            case .leftMouseDown: win.makeFirstResponder(web); web.mouseDown(with: e)
            case .leftMouseDragged: web.mouseDragged(with: e)
            case .leftMouseUp: web.mouseUp(with: e)
            case .rightMouseDown: web.rightMouseDown(with: e)
            default: web.rightMouseUp(with: e)
            }
        }
        var steps: [(NSEvent.EventType, NSPoint)] = [(right ? .rightMouseDown : .leftMouseDown, first)]
        for (p, q) in zip(pts, pts.dropFirst()) {
            for k in 1...12 { let f = CGFloat(k) / 12; steps.append((.leftMouseDragged, NSPoint(x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f))) }
        }
        steps.append((right ? .rightMouseUp : .leftMouseUp, last))
        func next(_ i: Int) {
            guard i < steps.count else { return DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { done(["ok": true]) } }
            send(steps[i].0, steps[i].1)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.016) { next(i + 1) }
        }
        next(0)
    }
    /// Command + a key as the menu bar takes it: the menu item with that key, its action sent to what has the keyboard in this window.
    /// The Mac's pasteboard holds `put` meanwhile, is read half a second later, and gets back everything he had on it.
    static func key(_ web: WKWebView, _ k: String, put: String?, secs: Double = 0.5, _ done: @escaping ([String: Any]) -> Void) {
        let all = (NSApp.mainMenu?.items ?? []).flatMap { t in (t.submenu?.items ?? []).map { (t.submenu?.title ?? "", $0) } }
        guard let (menu, item) = all.first(where: { $0.1.keyEquivalent == k && $0.1.keyEquivalentModifierMask.subtracting(.option) == .command }), let act = item.action
        else { return done(["ok": false, "message": "no menu item has Command \(k)"]) }
        hold(put: put, secs: secs, done) { end in
            var ok = web.window?.firstResponder?.tryToPerform(act, with: item) ?? false
            if !ok, let d = NSApp.delegate as? NSObject, d.responds(to: act) { d.perform(act, with: item); ok = true }
            end(["ok": ok, "menu": menu, "item": item.title])
        }
    }
    /// The Mac's pasteboard during a test step: holds `put`, is read when something was copied (secs at most), and gets back what he had
    static func hold(put: String? = nil, secs: Double = 60, _ done: @escaping ([String: Any]) -> Void, _ work: @escaping (@escaping ([String: Any]) -> Void) -> Void) {
        let pb = NSPasteboard.general
        let his: [NSPasteboardItem] = (pb.pasteboardItems ?? []).map { old in
            let new = NSPasteboardItem()
            for t in old.types { if let d = old.data(forType: t) { new.setData(d, forType: t) } }
            return new
        }
        pb.clearContents(); if let put { pb.setString(put, forType: .string) }
        let before = pb.changeCount, until = Date().addingTimeInterval(secs)
        work { out in
            func look() {
                if pb.changeCount == before, put == nil, Date() < until, out["ok"] as? Bool == true { return DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { look() } }
                let text = pb.string(forType: .string) ?? ""
                pb.clearContents(); if !his.isEmpty { pb.writeObjects(his) }
                done(out.merging(["pasteboard": text]) { a, _ in a })
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + (put == nil ? 0.05 : secs)) { look() }
        }
    }
}
