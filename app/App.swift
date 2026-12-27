// Ebook Reader (Mantra): reads EPUB, MOBI, AZW3, FB2 and CBZ, and reads them aloud (v3: Speechify Beatrice or the local Voice Engine);
// v4: scanned books too (a PDF without text, a folder or zip of page pictures), recognised by the Mac's own OCR (app/Scan.swift). The reading is done by foliate-js (MIT) in a web view;
// this Swift shell is the window, the menu, the Open panel, Finder's "open with", and the reading place.
// Built on this Mac by build.sh (his word 25.12.2026).
import AppKit

let VERSION = 54
let APP_NAME = "Ebook Reader (Mantra)"

@main
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    var window: DragBarWindow!
    let reader = Reader()
    var pending: [URL] = []

    static func main() {
        let app = NSApplication.shared
        let d = AppDelegate()
        app.delegate = d
        app.setActivationPolicy(.regular)
        app.run()
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        window = DragBarWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = APP_NAME
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden          // the page shows the title and author itself
        window.backgroundColor = NSColor(red: 0x17/255, green: 0x14/255, blue: 0x11/255, alpha: 1)
        window.appearance = NSAppearance(named: .darkAqua)
        window.minSize = NSSize(width: 640, height: 480)
        window.contentView = reader.webView
        window.setFrameAutosaveName("EbookReaderMain")
        if !window.setFrameUsingName("EbookReaderMain") { window.center() }
        // v48: a test copy (tools/*/test_*.py) opens on the MacBook's own display, never on the BenQ in front of him
        if Speech.testCopy, let s = NSScreen.screens.first(where: {
            CGDisplayIsBuiltin(($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID) ?? 0) != 0 }) {
            let v = s.visibleFrame, z = window.frame.size
            window.setFrame(NSRect(x: v.midX - z.width / 2, y: v.midY - z.height / 2, width: z.width, height: z.height), display: false)
        }
        if !Speech.testCopy {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else { window.orderFrontRegardless() }     // v46: a test copy never takes the keyboard from him
        reader.onTitle = { [weak self] t in self?.window.title = t }
        reader.onDragBar = { [weak self] b in self?.window.takeBar(b) }   // v5: the top bar moves the window
        // v26: full screen from the page (button, double click, door); the page is told when it changes by any path
        window.collectionBehavior.insert(.fullScreenPrimary)
        reader.onFullScreen = { [weak self] on in
            guard let w = self?.window, w.styleMask.contains(.fullScreen) != on else { return }
            w.toggleFullScreen(nil)
        }
        for (n, on) in [(NSWindow.didEnterFullScreenNotification, true), (NSWindow.didExitFullScreenNotification, false)] {
            NotificationCenter.default.addObserver(forName: n, object: window, queue: .main) { [weak self] _ in
                self?.reader.js("window.mantraFull && window.mantraFull(\(on))")
            }
        }
        reader.start()
        Export.shared.web = reader.webView
        Door.shared.reader = reader; Door.shared.start()   // v9 (R9): the API door, 127.0.0.1:8974
        // a book given on the command line (open --args, tests)
        let all = CommandLine.arguments.dropFirst()
        let args = all.filter { !$0.hasPrefix("-") }
        // tests: --read starts reading aloud when the book is open; --engine=live|local|edge picks the engine first
        if all.contains("--read") {
            reader.autoRead = all.first { $0.hasPrefix("--engine=") }.map { String($0.dropFirst(9)) } ?? ""
        }
        for a in args { pending.append(URL(fileURLWithPath: a)) }
        // v34: no book given = the last book read, on the page where it was left
        if pending.isEmpty, let last = Reader.lastBook() { pending.append(last) }   // v35: found again if renamed
        pending.forEach { reader.open($0) }
        pending = []
        if !Speech.testCopy { Updater.checkAtStart() }
    }

    // Finder: "Open With", double click, drop on the Dock icon
    func application(_ app: NSApplication, open urls: [URL]) {
        if reader.webView.window == nil { pending += urls; return }
        urls.prefix(1).forEach { reader.open($0) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    @objc func openDocument(_ s: Any?) { reader.choose() }
    @objc func exportSmall(_ s: Any?) {       // v53 (ER5a)
        guard let b = reader.scan.book else { return }
        let p = NSSavePanel()
        p.title = "Export as Small PDF"; p.allowedContentTypes = [.pdf]
        p.nameFieldStringValue = b.url.deletingPathExtension().lastPathComponent + " small.pdf"
        p.directoryURL = b.url.deletingLastPathComponent()
        p.message = Export.unknown(b).map { "\($0) is not known to the Mac's OCR: the pages stay pictures, smaller." }
            ?? "Text becomes real text, pictures stay. The book is not changed."
        p.beginSheetModal(for: window) { [weak self] r in      // on the reader's own window, on its display
            guard let self, r == .OK, let u = p.url, let why = Export.shared.start(b, to: u, replace: true) else { return }
            let a = NSAlert(); a.messageText = "Not exported"; a.informativeText = why; a.beginSheetModal(for: self.window)
        }
    }
    func validateMenuItem(_ i: NSMenuItem) -> Bool { i.action != #selector(exportSmall(_:)) || (reader.scan.book != nil && Export.shared.state["running"] as? Bool != true) }
    @objc func bigger(_ s: Any?) { reader.font(+10) }
    @objc func smaller(_ s: Any?) { reader.font(-10) }
    @objc func contents(_ s: Any?) { reader.js("document.getElementById('tocLink').click()") }
    @objc func pages(_ s: Any?) { reader.js("document.getElementById('pagesLink').click()") }
    @objc func readAloud(_ s: Any?) { reader.js("window.mantraRead?.toggle()") }
    @objc func settings(_ s: Any?) { reader.js("window.mantraRead?.settings()") }
    @objc func checkUpdate(_ s: Any?) { Updater.checkAtStart(delay: 0, manual: true) }

    func buildMenu() {
        let main = NSMenu()
        func item(_ m: NSMenu, _ t: String, _ a: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
            i.keyEquivalentModifierMask = mods
            m.addItem(i)
        }
        let appMenu = NSMenu()
        item(appMenu, "About \(APP_NAME)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), "")
        item(appMenu, "Settings…", #selector(settings(_:)), ",")
        item(appMenu, "Check for Updates…", #selector(checkUpdate(_:)), "")
        appMenu.addItem(.separator())
        item(appMenu, "Hide \(APP_NAME)", #selector(NSApplication.hide(_:)), "h")
        item(appMenu, "Quit \(APP_NAME)", #selector(NSApplication.terminate(_:)), "q")
        let file = NSMenu(title: "File")
        item(file, "Open…", #selector(openDocument(_:)), "o")
        item(file, "Export as Small PDF…", #selector(exportSmall(_:)), "e")
        item(file, "Close Window", #selector(NSWindow.performClose(_:)), "w")
        let edit = NSMenu(title: "Edit")
        item(edit, "Cut", #selector(NSText.cut(_:)), "x")          // v51: Cut and Paste for the text fields (the voice search)
        item(edit, "Copy", #selector(NSText.copy(_:)), "c")
        item(edit, "Paste", #selector(NSText.paste(_:)), "v")
        item(edit, "Select All", #selector(NSText.selectAll(_:)), "a")
        let view = NSMenu(title: "View")
        item(view, "Page Thumbnails", #selector(pages(_:)), "2", [.command, .option])   // v52: Preview's own key
        item(view, "Contents", #selector(contents(_:)), "t")
        item(view, "Bigger Text", #selector(bigger(_:)), "+")
        item(view, "Smaller Text", #selector(smaller(_:)), "-")
        item(view, "Read Aloud / Pause", #selector(readAloud(_:)), "r")
        item(view, "Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
        for (t, m) in [("", appMenu), ("File", file), ("Edit", edit), ("View", view)] {
            let top = NSMenuItem(title: t, action: nil, keyEquivalent: "")
            top.submenu = m
            main.addItem(top)
        }
        NSApp.mainMenu = main
    }
}
