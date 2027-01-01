// Audio.swift (v9, R9): the reader's own sound out. Marko, 19.12.2026: "to ebook reader add output device. Up there, upper
// right corner, output audio device. And then we can switch it from reader and add API door to the reader."
// Why native: the page's <audio> plays inside macOS's WebKit GPU helper (started by launchd, shared by every web-view app),
// which no per-app mixer can route and which offers no device choice. So each sentence (the mp3 the cache already holds) is
// played here: AVAudioEngine, player -> time/pitch (speed without chipmunk) -> mixer (the strip's volume and mute) -> the
// chosen output device. The page keeps its highlight on THIS clock: 30 times a second the player's own time (in the clip's
// seconds) and the level go to window.__mantraAudio.
// The strip is the AAM standard (MANTRA_MANIFEST memory aam-mixer-standard): device + dB volume + mute + meter, remembered,
// -12 dB when new, never the Mac's volume. The device list is copied from Application Audio Mixer (APP_AUDIO_MIXER_PRIVATE
// app/Outputs.swift), the device switch from Plugin Cloning Desk's Monitor.swift; copied, not linked.
import AppKit
import AVFoundation
import CoreAudio
import WebKit

struct OutDev: Hashable { let id: AudioDeviceID; let uid: String; let name: String }

enum Outs {
    private static func addr(_ sel: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }
    private static func string(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector) -> String {
        var a = addr(sel); var v: Unmanaged<CFString>?; var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(obj, &a, 0, nil, &size, &v) == noErr, let s = v else { return "" }
        return s.takeRetainedValue() as String
    }
    /// every device that can play, as System Settings lists them
    static func all() -> [OutDev] {
        var a = addr(kAudioHardwarePropertyDevices); var size: UInt32 = 0
        let sysObj = AudioObjectID(kAudioObjectSystemObject)
        guard AudioObjectGetPropertyDataSize(sysObj, &a, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(sysObj, &a, 0, nil, &size, &ids) == noErr else { return [] }
        var out: [OutDev] = []
        for d in ids {
            var sa = addr(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput); var ss: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(d, &sa, 0, nil, &ss) == noErr, ss > 0 else { continue }
            let uid = string(d, kAudioDevicePropertyDeviceUID), name = string(d, kAudioObjectPropertyName)
            if uid.isEmpty || uid.hasPrefix("mantra.appmixer.") || name.hasPrefix("CADefaultDeviceAggregate") { continue }   // the engine's own
            out.append(OutDev(id: d, uid: uid, name: name.isEmpty ? uid : name))
        }
        return out.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }
    static func find(_ q: String, in list: [OutDev]) -> OutDev? {
        let l = q.lowercased()
        return list.first { $0.uid == q } ?? list.first { $0.name.lowercased() == l } ?? list.first { $0.name.lowercased().contains(l) }
    }
    static func defaultUID() -> String {
        var a = addr(kAudioHardwarePropertyDefaultOutputDevice); var id = AudioDeviceID(0); var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size, &id) == noErr else { return "" }
        return string(id, kAudioDevicePropertyDeviceUID)
    }
}

final class NativeAudio: NSObject, WKScriptMessageHandlerWithReply {
    static let shared = NativeAudio()
    weak var webView: WKWebView?
    private let d = UserDefaults.standard
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let pitch = AVAudioUnitTimePitch()
    private let strip = AVAudioMixerNode()
    private var file: AVAudioPCMBuffer?                 // the clip, converted once to the chain's format
    /// the one format of the whole chain: time/pitch refuses a mono 24 kHz mp3 (-10868), so every clip is converted to this
    private let fmt = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
    private var token = 0
    private var clip = 0                                // the page's number of the clip, sent back with every tick (ER58c)
    private var startedAt: AVAudioFramePosition = 0
    private var level: Float = 0
    private var timer: Timer?
    private(set) var playing = false
    private(set) var path = ""

    /// the chosen device ("" = the Mac's default), the strip's dB (-60 = off) and mute; remembered; -12 dB when new
    var deviceUID: String { d.string(forKey: "audioOut") ?? "" }
    var db: Float { d.object(forKey: "audioDb") == nil ? -12 : d.float(forKey: "audioDb") }
    var muted: Bool { d.bool(forKey: "audioMute") }

    override init() {
        super.init()
        engine.attach(player); engine.attach(pitch); engine.attach(strip)
        engine.connect(player, to: pitch, format: fmt)
        engine.connect(pitch, to: strip, format: fmt)
        engine.connect(strip, to: engine.mainMixerNode, format: fmt)
        pitch.rate = 1
        applyStrip()
        strip.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buf, _ in
            guard let self, let ch = buf.floatChannelData else { return }
            let n = Int(buf.frameLength); var peak: Float = 0
            for c in 0..<Int(buf.format.channelCount) { for i in 0..<n { peak = max(peak, abs(ch[c][i])) } }
            self.level = peak
        }
        NotificationCenter.default.addObserver(self, selector: #selector(configChanged), name: .AVAudioEngineConfigurationChange, object: engine)
    }

    // MARK: the strip
    func devices() -> [[String: Any]] {
        let def = Outs.defaultUID()
        return Outs.all().map { ["name": $0.name, "uid": $0.uid, "default": $0.uid == def] }
    }
    var deviceName: String {
        let all = Outs.all()
        if deviceUID.isEmpty { return "Mac default (" + (all.first { $0.uid == Outs.defaultUID() }?.name ?? "?") + ")" }
        return all.first { $0.uid == deviceUID }?.name ?? "not connected"
    }
    /// "" or "default" = the Mac's default; else a name or uid. False when no such device.
    @discardableResult func setDevice(_ q: String) -> Bool {
        if q.isEmpty || q.lowercased() == "default" { d.removeObject(forKey: "audioOut") }
        else { guard let dev = Outs.find(q, in: Outs.all()) else { return false }; d.set(dev.uid, forKey: "audioOut") }
        let was = playing
        let t = currentTime
        stopEngine()
        if was, let f = file { schedule(f, from: t); try? startEngine(); player.play(); playing = true }
        return true
    }
    func setStrip(db v: Float?, mute m: Bool?) {
        if let v { d.set(max(-60, min(6, v)), forKey: "audioDb") }
        if let m { d.set(m, forKey: "audioMute") }
        applyStrip()
    }
    private func applyStrip() {
        strip.outputVolume = muted || db <= -60 ? 0 : powf(10, db / 20)
    }
    var state: [String: Any] {
        ["device": deviceName, "device_uid": deviceUID, "db": Double(db), "mute": muted, "playing": playing, "t": currentTime]
    }

    // MARK: the engine on the chosen device
    private func startEngine() throws {
        if engine.isRunning { return }
        if let au = engine.outputNode.audioUnit {
            let want = deviceUID.isEmpty ? Outs.defaultUID() : deviceUID
            if var id = Outs.all().first(where: { $0.uid == want })?.id {
                AudioUnitSetProperty(au, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &id, UInt32(MemoryLayout<AudioDeviceID>.size))
            }
        }
        // (Monitor.swift's wire) the last connection at the device's own rate: BlackHole runs at 48 kHz, the speakers may not
        let outRate = engine.outputNode.outputFormat(forBus: 0).sampleRate
        let f = AVAudioFormat(standardFormatWithSampleRate: outRate > 0 ? outRate : 48000, channels: 2)
        engine.disconnectNodeOutput(engine.mainMixerNode)
        engine.connect(engine.mainMixerNode, to: engine.outputNode, format: f)
        engine.prepare()
        try engine.start()
    }
    private func stopEngine() { player.stop(); engine.stop() }
    @objc private func configChanged() { if playing { _ = setDevice(deviceUID) } }

    // MARK: playing one clip
    var currentTime: Double {
        guard file != nil, let nt = player.lastRenderTime, let pt = player.playerTime(forNodeTime: nt) else { return 0 }
        return max(0, Double(startedAt + pt.sampleTime) / fmt.sampleRate)
    }
    /// the clip read and converted to the chain's format (stereo 48 kHz float)
    private func load(_ url: URL) -> AVAudioPCMBuffer? {
        guard let f = try? AVAudioFile(forReading: url), f.length > 0,
              let src = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)),
              (try? f.read(into: src)) != nil, let conv = AVAudioConverter(from: f.processingFormat, to: fmt) else { return nil }
        let cap = AVAudioFrameCount(Double(src.frameLength) * fmt.sampleRate / f.processingFormat.sampleRate) + 4096
        guard let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: cap) else { return nil }
        var given = false
        var err: NSError?
        conv.convert(to: out, error: &err) { _, st in
            if given { st.pointee = .endOfStream; return nil }
            given = true; st.pointee = .haveData; return src
        }
        return err == nil && out.frameLength > 0 ? out : nil
    }
    private func schedule(_ b: AVAudioPCMBuffer, from t: Double) {
        let start = AVAudioFramePosition(max(0, t) * fmt.sampleRate)
        startedAt = start
        token += 1
        let my = token
        let frames = AVAudioFrameCount(max(0, AVAudioFramePosition(b.frameLength) - start))
        guard frames > 0, let part = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames) else { return }
        part.frameLength = frames
        for c in 0..<Int(fmt.channelCount) {
            if let dst = part.floatChannelData?[c], let srcp = b.floatChannelData?[c] { dst.update(from: srcp + Int(start), count: Int(frames)) }
        }
        player.scheduleBuffer(part, at: nil, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, my == self.token, self.playing else { return }
                self.playing = false
                self.push(ended: true)
            }
        }
    }
    func play(path p: String, rate: Float, from t: Double = 0) -> String? {
        guard let f = load(URL(fileURLWithPath: p)) else { return "the clip could not be opened" }
        stopEngine()
        file = f; path = p
        pitch.rate = max(0.5, min(4, rate))          // v45: up to 4x
        schedule(f, from: t)
        do { try startEngine() } catch { return "the output device would not start: \(error.localizedDescription)" }
        player.play(); playing = true
        startClock()
        return nil
    }
    func pause() { guard playing else { return }; player.pause(); playing = false; push(ended: false) }
    func resume() { guard !playing, file != nil else { return }; try? startEngine(); player.play(); playing = true; startClock() }
    func stop() { token += 1; playing = false; stopEngine(); file = nil; path = "" }
    func setRate(_ r: Float) { pitch.rate = max(0.5, min(4, r)) }

    private func startClock() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] t in
            guard let self else { t.invalidate(); return }
            self.push(ended: false)
            if !self.playing { t.invalidate() }
        }
    }
    private func push(ended: Bool) {
        let js = "window.__mantraAudio && window.__mantraAudio.tick(\(currentTime), \(level), \(playing), \(ended), \(clip))"
        webView?.evaluateJavaScript(js, completionHandler: nil)
        level *= 0.85
    }

    // MARK: the page asks (webkit.messageHandlers.audio)
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let b = m.body as? [String: Any], let type = b["type"] as? String else { return replyHandler(nil, "bad message") }
        switch type {
        case "play":
            // only clips of the reader's own speech cache
            guard let p = b["file"] as? String, p.hasPrefix(Speech.cacheRootPath) else { return replyHandler(["ok": false, "error": "no such clip"], nil) }
            let was = clip
            clip = (b["clip"] as? NSNumber)?.intValue ?? 0
            if let e = play(path: p, rate: (b["rate"] as? NSNumber)?.floatValue ?? 1, from: (b["from"] as? NSNumber)?.doubleValue ?? 0) { clip = was; return replyHandler(["ok": false, "error": e], nil) }
            replyHandler(["ok": true], nil)
        case "pause": pause(); replyHandler(["ok": true], nil)
        case "resume": resume(); replyHandler(["ok": true], nil)
        case "stop": stop(); replyHandler(["ok": true], nil)
        case "rate": setRate((b["rate"] as? NSNumber)?.floatValue ?? 1); replyHandler(["ok": true], nil)
        case "devices": replyHandler(["devices": devices(), "state": state], nil)
        case "device":
            let ok = setDevice((b["name"] as? String) ?? "")
            replyHandler(["ok": ok, "state": state], nil)
        case "strip":
            setStrip(db: (b["db"] as? NSNumber)?.floatValue, mute: b["mute"] as? Bool)
            replyHandler(["ok": true, "state": state], nil)
        default: replyHandler(nil, "unknown \(type)")
        }
    }
}
