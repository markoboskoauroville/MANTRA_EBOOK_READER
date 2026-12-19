// v5 (Marko 19.12.2026: "Top is too narrow and I cannot grab it with mouse and drag it around"): the page's top bar moves
// the window. A WKWebView takes every mouse press itself, so neither the transparent title bar nor CSS
// -webkit-app-region (Electron only) can drag it. The page (web/dragbar.js) tells us the bar's height and the boxes of
// the links in it; a press in the bar outside those boxes and outside the three window buttons moves the window
// (performDrag), a double click zooms it like a real title bar. Rule: MANTRA_MANIFEST modules/draggable-top-bar.md.
import AppKit

final class DragBarWindow: NSWindow {
    /// height of the drag bar from the top of the window, in points (the page's CSS pixels; the web view is not zoomed)
    var barHeight: CGFloat = 64
    /// boxes in the bar that stay clickable (links, buttons): x, y from the top-left, in points
    var noDrag: [CGRect] = []

    override func sendEvent(_ e: NSEvent) {
        if e.type == .leftMouseDown, inDragBar(e.locationInWindow) {
            if e.clickCount == 2 { performZoom(nil) } else { performDrag(with: e) }
            return
        }
        super.sendEvent(e)
    }

    func inDragBar(_ p: NSPoint) -> Bool {
        guard !styleMask.contains(.fullScreen), let cv = contentView else { return false }
        let top = CGPoint(x: p.x, y: cv.bounds.height - p.y)          // from the top-left, like the page
        guard top.y >= 0, top.y < barHeight else { return false }
        for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            if let v = standardWindowButton(b), v.convert(v.bounds, to: nil).insetBy(dx: -4, dy: -4).contains(p) { return false }
        }
        return !noDrag.contains { $0.contains(top) }
    }

    /// the page's {type:'dragbar', bar: <height>, rects: [[x, y, w, h], ...]}
    func takeBar(_ b: [String: Any]) {
        if let h = (b["bar"] as? NSNumber)?.doubleValue, h > 0 { barHeight = CGFloat(h) }
        noDrag = (b["rects"] as? [[NSNumber]] ?? []).compactMap { r in
            r.count == 4 ? CGRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue) : nil
        }
    }
}
