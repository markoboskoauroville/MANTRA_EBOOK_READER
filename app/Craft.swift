// Craft.swift (v54, ER5b): the export asks the ArtCraft suite, through its command doors, with no window. Marko, 27.12.2026: "my ebook reader can
// ask ArtCraft during exporting of the PDF to vectorize ... make this PDF as smallest as possible and in highest possible quality".
// VectorCraft (imageTrace.makeAndExpand) turns flat ink of one colour into paths; PdfCraft (doc_optimize, nothing lossy) packs the finished file.
// A tool that is not there: nil, the caller keeps the bitmap and says so.
import AppKit

enum Craft {
    private static let env = ProcessInfo.processInfo.environment
    private static let home = getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) } ?? NSHomeDirectory()
    private static func tool(_ key: String, _ places: [String]) -> String? {
        if let own = env[key] { return FileManager.default.isExecutableFile(atPath: own) ? own : nil }
        return places.first { FileManager.default.isExecutableFile(atPath: $0) }
    }
    static var vector: String? { tool("MANTRA_VECTORCRAFT", ["/Applications/VectorCraft.app/Contents/MacOS/vectorcraft-cli", home + "/.local/bin/vectorcraft-cli"]) }
    static var pdf: String? { tool("MANTRA_PDFCRAFT", ["/Applications/PdfCraft.app/Contents/MacOS/pdfcraft-cli", home + "/.local/bin/pdfcraft-cli"]) }

    private static func run(_ path: String, _ args: [String], _ secs: Double) -> Bool {
        let p = Process(), done = DispatchSemaphore(value: 0)
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args
        p.standardInput = FileHandle.nullDevice; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        p.terminationHandler = { _ in done.signal() }
        do { try p.run() } catch { return false }
        if done.wait(timeout: .now() + secs) == .timedOut { p.terminate(); return false }
        return p.terminationStatus == 0
    }

    /// paths 25: a third fewer points than the preset (50) and the same shape at 400 %
    /// a grey picture -> its ink as one path, in the picture's pixels, y down; whole numbers, so that it packs small
    static func trace(_ cg: CGImage, threshold: Int, noise: Int) -> CGPath? {
        guard let tool = vector else { return nil }
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("er-trace-\(UUID().uuidString)")
        let png = base.appendingPathExtension("png"), svg = base.appendingPathExtension("svg")
        defer { try? FileManager.default.removeItem(at: png); try? FileManager.default.removeItem(at: svg) }
        guard let data = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]), (try? data.write(to: png)) != nil else { return nil }
        let set = "{\"preset\":\"Default\",\"params\":{\"threshold\":\(threshold),\"noise\":\(noise),\"paths\":25,\"ignoreWhite\":true}}"
        guard run(tool, ["run", "--in", png.path, "--cmd", "select.all", "--cmd", "imageTrace.makeAndExpand", "--params", set, "--export", svg.path], 30),
              let s = try? String(contentsOf: svg, encoding: .utf8) else { return nil }
        let path = CGMutablePath()
        for d in s.components(separatedBy: " d=\"").dropFirst() { guard add(d.prefix { $0 != "\"" }, to: path) else { return nil } }
        return path.isEmpty ? nil : path
    }
    /// VectorCraft writes M L C Z, absolute; anything else = not understood
    private static func add(_ d: Substring, to path: CGMutablePath) -> Bool {
        var op: Character = " ", n: [CGFloat] = []
        func flush() -> Bool {
            let p = stride(from: 0, to: n.count - 1, by: 2).map { CGPoint(x: n[$0].rounded(), y: n[$0 + 1].rounded()) }
            defer { n = [] }
            switch op {
            case " ": return n.isEmpty
            case "M": guard let f = p.first else { return false }; path.move(to: f); p.dropFirst().forEach { path.addLine(to: $0) }
            case "L": p.forEach { path.addLine(to: $0) }
            case "C": guard p.count % 3 == 0 else { return false }; for i in stride(from: 0, to: p.count, by: 3) { path.addCurve(to: p[i + 2], control1: p[i], control2: p[i + 1]) }
            case "Z": path.closeSubpath()
            default: return false
            }
            return true
        }
        var word = ""
        func number() -> Bool { if word.isEmpty { return true }; guard let v = Double(word) else { return false }; n.append(v); word = ""; return true }
        for c in d {
            if c.isLetter { guard number(), flush() else { return false }; op = c }
            else if c == " " || c == "," || c == "\n" { guard number() else { return false } }
            else { word.append(c) }
        }
        return number() && flush()
    }

    /// the path (a picture of W x H pixels, y down) at its place on the page. Quartz writes every number in page points with four decimals,
    /// whatever the scale: rounded to 0.05 point here, the file is less than half
    static func place(_ path: CGPath, _ to: CGRect, _ W: Int, _ H: Int) -> CGPath {
        let out = CGMutablePath()
        func at(_ p: CGPoint) -> CGPoint { CGPoint(x: ((to.minX + p.x * to.width / CGFloat(W)) * 20).rounded() / 20, y: ((to.maxY - p.y * to.height / CGFloat(H)) * 20).rounded() / 20) }
        path.applyWithBlock { e in let p = e.pointee.points
            switch e.pointee.type {
            case .moveToPoint: out.move(to: at(p[0]))
            case .addLineToPoint: out.addLine(to: at(p[0]))
            case .addCurveToPoint: out.addCurve(to: at(p[2]), control1: at(p[0]), control2: at(p[1]))
            default: out.closeSubpath()
            }
        }
        return out
    }
    /// about how many bytes the path takes in a PDF
    static func bytes(_ path: CGPath) -> Int {
        var s = ""
        path.applyWithBlock { e in
            let k = [CGPathElementType.moveToPoint: (1, "m"), .addLineToPoint: (1, "l"), .addQuadCurveToPoint: (2, "v"), .addCurveToPoint: (3, "c")][e.pointee.type] ?? (0, "h")
            for i in 0..<k.0 { s += String(format: "%g %g ", e.pointee.points[i].x, e.pointee.points[i].y) }
            s += k.1 + "\n"
        }
        return packed(Data(s.utf8))
    }
    static func packed(_ d: Data) -> Int { (try? (d as NSData).compressed(using: .zlib).length) ?? d.count }

    /// the finished PDF packed without loss; the file is changed only when the result is smaller and has every page
    static func pack(_ file: URL, pages: Int) {
        guard let tool = pdf else { return }
        let out = file.appendingPathExtension("pdf"), script = file.appendingPathExtension("json"), fm = FileManager.default
        defer { try? fm.removeItem(at: out); try? fm.removeItem(at: script) }
        let keep: [String: Any] = ["downsample": false, "compression": "retain"]
        let steps: [[String: Any]] = [["tool": "doc_open", "args": ["path": file.path]],
                                      ["tool": "doc_optimize", "args": ["doc": 1, "path": out.path, "color": keep, "gray": keep, "mono": keep]]]
        guard let d = try? JSONSerialization.data(withJSONObject: steps), (try? d.write(to: script)) != nil,
              run(tool, ["run", "--script", script.path], 300), let done = CGPDFDocument(out as CFURL), done.numberOfPages == pages,
              Export.size(out) > 0, Export.size(out) < Export.size(file) else { return }
        _ = try? fm.replaceItemAt(file, withItemAt: out)
    }
}
