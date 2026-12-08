// Ohùn — Mac app shell.
// Shows the same web page as the website (bundled in Resources/web) inside a native window,
// and adds what a browser can't do: remember folders, read any file on disk, and drag real
// audio files (or just a selected part) straight into Premiere, After Effects, Finder…

import Cocoa
import WebKit
import AVFoundation

let defaults = UserDefaults.standard
let clipsDir: URL = {
    let u = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Music/Ohun Clips", isDirectory: true)
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    return u
}()

// MARK: - Library (folders the user added)

final class Library {
    var roots: [String] { get { defaults.stringArray(forKey: "roots") ?? [] } set { defaults.set(newValue, forKey: "roots") } }

    func add(_ path: String) { var r = roots; if !r.contains(path) { r.append(path) }; roots = r }
    func remove(_ path: String) { roots = roots.filter { $0 != path } }
    func contains(file: String) -> Bool {
        let p = (file as NSString).standardizingPath
        return roots.contains { p.hasPrefix(($0 as NSString).standardizingPath + "/") }
            || p.hasPrefix(clipsDir.path + "/")
    }

    static let audioExt: Set<String> = ["wav","wave","bwf","mp3","aif","aiff","aifc","flac","ogg","oga","opus","m4a","aac","caf","webm"]

    /// [{name, path, files: [[relativePath, size]]}]
    func scan() -> [[String: Any]] {
        var out: [[String: Any]] = []
        let fm = FileManager.default
        for root in roots {
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: root, isDirectory: &isDir), isDir.boolValue else { continue }
            let rootURL = URL(fileURLWithPath: root)
            var files: [[Any]] = []
            let keys: [URLResourceKey] = [.isRegularFileKey, .fileSizeKey]
            if let en = fm.enumerator(at: rootURL, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles, .skipsPackageDescendants]) {
                let prefixLen = rootURL.path.count + 1
                for case let u as URL in en {
                    guard Library.audioExt.contains(u.pathExtension.lowercased()) else { continue }
                    let v = try? u.resourceValues(forKeys: Set(keys))
                    guard v?.isRegularFile == true else { continue }
                    let rel = String(u.path.dropFirst(prefixLen))
                    files.append([rel, v?.fileSize ?? 0])
                }
            }
            out.append(["name": rootURL.lastPathComponent, "path": rootURL.path, "files": files])
        }
        return out
    }
}

// MARK: - Serves the page and the audio files to the web view (ohun://app/…)

final class SchemeHandler: NSObject, WKURLSchemeHandler {
    let webRoot: URL
    let library: Library
    init(webRoot: URL, library: Library) { self.webRoot = webRoot; self.library = library }
    private var stopped = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            var data: Data?
            var mime = "application/octet-stream"
            if url.path == "/__file" {
                let p = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "p" }?.value ?? ""
                if self.library.contains(file: p) { data = try? Data(contentsOf: URL(fileURLWithPath: p), options: .mappedIfSafe) }
                mime = "audio/" + (p as NSString).pathExtension.lowercased()
            } else {
                var rel = url.path; if rel == "/" || rel.isEmpty { rel = "/index.html" }
                let file = self.webRoot.appendingPathComponent(String(rel.dropFirst())).standardizedFileURL
                if file.path.hasPrefix(self.webRoot.standardizedFileURL.path) { data = try? Data(contentsOf: file) }
                switch file.pathExtension {
                case "html": mime = "text/html"
                case "css": mime = "text/css"
                case "js": mime = "text/javascript"
                case "svg": mime = "image/svg+xml"
                case "png": mime = "image/png"
                case "ttf": mime = "font/ttf"
                default: break
                }
            }
            DispatchQueue.main.async {
                if self.stopped.remove(ObjectIdentifier(task)) != nil { return }
                if let data = data {
                    let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                               headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)", "Cache-Control": "no-store"])!
                    task.didReceive(resp); task.didReceive(data); task.didFinish()
                } else {
                    let resp = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!
                    task.didReceive(resp); task.didReceive(Data()); task.didFinish()
                }
            }
        }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { stopped.insert(ObjectIdentifier(task)) }
}

// MARK: - Web view that accepts dropped folders

final class OhunWebView: WKWebView {
    var onFolders: (([URL]) -> Void)?
    var onHover: ((Bool) -> Void)?

    private func folders(_ info: NSDraggingInfo) -> [URL] {
        let urls = info.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        return urls.filter { $0.pathExtension.lowercased() == "ohun" || (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if folders(sender).isEmpty { return [] }
        onHover?(true); return .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { folders(sender).isEmpty ? [] : .copy }
    override func draggingExited(_ sender: NSDraggingInfo?) { onHover?(false) }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { !folders(sender).isEmpty }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let f = folders(sender); onHover?(false)
        guard !f.isEmpty else { return false }
        onFolders?(f); return true
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate, NSDraggingSource {
    var window: NSWindow!
    var web: OhunWebView!
    let library = Library()

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        let webRoot = Bundle.main.resourceURL!.appendingPathComponent("web")

        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(SchemeHandler(webRoot: webRoot, library: library), forURLScheme: "ohun")
        cfg.userContentController.add(self, name: "ohun")
        cfg.mediaTypesRequiringUserActionForPlayback = []   // let previews play as soon as they've loaded
        let storeJSON = (try? JSONSerialization.data(withJSONObject: defaults.dictionary(forKey: "store") ?? [:])).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        cfg.userContentController.addUserScript(WKUserScript(source: "window.__OHUN_STORE__ = \(storeJSON);", injectionTime: .atDocumentStart, forMainFrameOnly: true))

        web = OhunWebView(frame: .zero, configuration: cfg)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.onHover = { [weak self] on in self?.js("Ohun.nativeDragHover(\(on))") }
        web.onFolders = { [weak self] urls in
            guard let self = self else { return }
            let shared = urls.filter { $0.pathExtension.lowercased() == "ohun" }
            let dirs = urls.filter { $0.pathExtension.lowercased() != "ohun" }
            dirs.forEach { self.library.add($0.path) }
            if !dirs.isEmpty { self.sendLibrary() }
            shared.forEach { self.importOhun($0) }
        }
        if #available(macOS 13.3, *) { web.isInspectable = true }

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Ohùn"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.minSize = NSSize(width: 860, height: 560)
        window.backgroundColor = NSColor(red: 0.078, green: 0.086, blue: 0.102, alpha: 1)  // matches the page's top bar
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("OhunMain")
        window.makeKeyAndOrderFront(nil)

        // remember the latest mouse event: a file drag must start from one
        // File drags out of the window: the page "arms" a file on mouse-down (a row, the selection, the Drag button);
        // as soon as the mouse moves we start a real macOS file drag from this very event. Reliable into any app.
        NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] e in
            guard let self = self, e.window === self.window else { return e }
            switch e.type {
            case .leftMouseDown:
                self.downPoint = e.locationInWindow; self.armed = nil
            case .leftMouseDragged:
                if let a = self.armed, hypot(e.locationInWindow.x - self.downPoint.x, e.locationInWindow.y - self.downPoint.y) > 4 {
                    self.armed = nil
                    if let url = self.resolve(a) { self.startDrag(url, event: e); return nil }
                }
            default:
                self.armed = nil
            }
            return e
        }

        web.load(URLRequest(url: URL(string: "ohun://app/index.html")!))
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }


    func js(_ s: String) { web.evaluateJavaScript(s, completionHandler: nil) }
    func jsonString(_ o: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: o)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    }

    func sendLibrary(then extra: String? = nil) {
        js("Ohun.nativeLoading(true, 'Reading your sounds…')")
        DispatchQueue.global(qos: .userInitiated).async {
            let roots = self.library.scan()
            let json = self.jsonString(roots)
            DispatchQueue.main.async { self.js("Ohun.nativeLibrary(\(json))" + (extra.map { ";" + $0 } ?? "")) }
        }
    }

    // MARK: messages from the page
    func userContentController(_ uc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let m = message.body as? [String: Any], let type = m["type"] as? String else { return }
        switch type {
        case "ready":
            pageReady = true
            sendLibrary()
            let q = pendingOpen; pendingOpen = []
            q.forEach { importOhun($0) }
        case "exportProject":
            exportProject(m)
        case "openProject":
            let p = NSOpenPanel()
            p.allowedContentTypes = [.init(filenameExtension: "ohun") ?? .data]
            p.allowsMultipleSelection = true
            p.message = "Open a shared Ohùn project"
            p.beginSheetModal(for: window) { r in if r == .OK { p.urls.forEach { self.importOhun($0) } } }
        case "pick":
            let p = NSOpenPanel()
            p.canChooseDirectories = true; p.canChooseFiles = false; p.allowsMultipleSelection = true
            p.prompt = "Add to Ohùn"; p.message = "Choose one or more sound folders"
            p.beginSheetModal(for: window) { r in
                guard r == .OK else { return }
                p.urls.forEach { self.library.add($0.path) }
                self.sendLibrary()
            }
        case "removeRoot":
            if let path = m["path"] as? String { library.remove(path) }
        case "store":
            if let k = m["key"] as? String, let v = m["value"] as? String {
                var d = defaults.dictionary(forKey: "store") ?? [:]; d[k] = v; defaults.set(d, forKey: "store")
            }
        case "durations":
            let paths = m["paths"] as? [String] ?? []
            DispatchQueue.global(qos: .utility).async {
                var out: [String: Double] = [:]
                for p in paths where self.library.contains(file: p) {
                    if let f = try? AVAudioFile(forReading: URL(fileURLWithPath: p)), f.fileFormat.sampleRate > 0 {
                        out[p] = Double(f.length) / f.fileFormat.sampleRate
                    } else { out[p] = -1 }
                }
                let json = self.jsonString(out)
                DispatchQueue.main.async { self.js("Ohun.nativeDurations(\(json))") }
            }
        case "arm":
            // a file is under the mouse and may be dragged out: either an original sound or a prepared cut part
            if let p = m["path"] as? String, library.contains(file: p) { armed = .file(URL(fileURLWithPath: p)) }
            else if let c = m["clip"] as? String { armed = .clip(c) }
        case "prepare":
            writePrepared(m)
        case "save":
            if let p = m["path"] as? String, library.contains(file: p) {
                saveAs(name: (m["name"] as? String) ?? (p as NSString).lastPathComponent) { dest in
                    try? FileManager.default.removeItem(at: dest)
                    try FileManager.default.copyItem(at: URL(fileURLWithPath: p), to: dest)
                }
            }
        case "saveData":
            if let b = m["data"] as? String, let data = Data(base64Encoded: b) {
                saveAs(name: (m["name"] as? String) ?? "clip.wav") { dest in try data.write(to: dest) }
            }
        case "net":
            net(m)
        case "fsDownload":
            fsDownload(m)
        case "copy":
            if let t = m["text"] as? String { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t, forType: .string) }
        case "log":
            if let msg = m["msg"] as? String { print("[page] \(msg)"); fflush(stdout) }
        case "reveal":
            if let p = m["path"] as? String { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) }
        case "openURL":
            if let s = m["url"] as? String, let u = URL(string: s), u.scheme?.hasPrefix("http") == true { NSWorkspace.shared.open(u) }
        default: break
        }
    }

    // MARK: Freesound (network on the page's behalf — only to freesound.org)
    func allowedHost(_ u: URL) -> Bool {
        guard u.scheme == "https", let h = u.host?.lowercased() else { return false }
        return h == "freesound.org" || h.hasSuffix(".freesound.org")
    }
    func net(_ m: [String: Any]) {
        guard let id = m["id"] as? Int, let s = m["url"] as? String, let url = URL(string: s), allowedHost(url) else {
            if let id = m["id"] as? Int { js("Ohun.netDone(\(id), 0, '')") }; return
        }
        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = (m["method"] as? String) ?? "GET"
        (m["headers"] as? [String: String])?.forEach { req.setValue($0.value, forHTTPHeaderField: $0.key) }
        if let b = m["body"] as? String { req.httpBody = b.data(using: .utf8) }
        req.setValue("Ohun/0.1 (macOS)", forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let b64 = (data ?? Data()).base64EncodedString()
            DispatchQueue.main.async { self.js("Ohun.netDone(\(id), \(status), '\(b64)')") }
        }.resume()
    }
    /// Downloads go to ~/Music/Ohun Library/Freesound (added to the library automatically) with a credits file.
    func fsDownload(_ m: [String: Any]) {
        let fsid = (m["fsid"] as? Int) ?? 0
        func done(_ ok: Bool, _ msg: String) {
            let safe = msg.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "'", with: "’")
            DispatchQueue.main.async { self.js("Ohun.fsDownloaded(\(fsid), \(ok), '\(safe)')") }
        }
        guard let s = m["url"] as? String, let url = URL(string: s), allowedHost(url), let token = m["token"] as? String else { done(false, "Download failed"); return }
        let name = safeName(m["name"] as? String)
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Music/Ohun Library/Freesound", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var req = URLRequest(url: url, timeoutInterval: 120)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("Ohun/0.1 (macOS)", forHTTPHeaderField: "User-Agent")
        URLSession.shared.downloadTask(with: req) { tmp, resp, err in
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard let tmp = tmp, status == 200 else {
                done(false, status == 401 ? "Freesound login expired — log in again in Freesound settings" :
                            status == 429 ? "Your Freesound allowance for today is used up" :
                            "Download failed (\(status == 0 ? (err?.localizedDescription ?? "offline") : String(status)))")
                return
            }
            let dest = dir.appendingPathComponent(name)
            try? FileManager.default.removeItem(at: dest)
            do { try FileManager.default.moveItem(at: tmp, to: dest) } catch { done(false, "Couldn’t save the file"); return }
            if let credit = m["credit"] as? String {
                let cf = dir.appendingPathComponent("Freesound credits.txt")
                let old = (try? String(contentsOf: cf, encoding: .utf8)) ?? ""
                if !old.contains(credit) { try? (old + credit + "\n").write(to: cf, atomically: true, encoding: .utf8) }
            }
            DispatchQueue.main.async {
                self.library.add(dir.path)
                self.sendLibrary()
                done(true, "Added to your library (folder “Freesound”)")
            }
        }.resume()
    }

    // MARK: Sharing projects (.ohun = zip of project.json + sounds/)
    var pageReady = false
    var pendingOpen: [URL] = []
    func application(_ sender: NSApplication, open urls: [URL]) {
        let files = urls.filter { $0.pathExtension.lowercased() == "ohun" }
        if pageReady { files.forEach { importOhun($0) } } else { pendingOpen += files }
    }
    func run(_ tool: String, _ args: [String], in dir: URL? = nil) -> Bool {
        let p = Process(); p.executableURL = URL(fileURLWithPath: tool); p.arguments = args
        if let d = dir { p.currentDirectoryURL = d }
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        do { try p.run(); p.waitUntilExit(); return p.terminationStatus == 0 } catch { return false }
    }
    func toastJS(_ msg: String) { js("toast('\(msg.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "'", with: "’"))', 3500)") }

    func exportProject(_ m: [String: Any]) {
        guard let manifest = m["manifest"] as? String, let sounds = m["sounds"] as? [[String: String]] else { return }
        let p = NSSavePanel()
        p.nameFieldStringValue = safeName(m["name"] as? String ?? "Project.ohun")
        p.message = "Save this project as one file you can send to anyone with Ohùn"
        p.beginSheetModal(for: window) { r in
            guard r == .OK, let dest = p.url else { return }
            self.js("Ohun.nativeLoading(true, 'Packing your project…')")
            DispatchQueue.global(qos: .userInitiated).async {
                let fm = FileManager.default
                let tmp = fm.temporaryDirectory.appendingPathComponent("ohun-export-\(UUID().uuidString)", isDirectory: true)
                try? fm.createDirectory(at: tmp.appendingPathComponent("sounds"), withIntermediateDirectories: true)
                try? manifest.write(to: tmp.appendingPathComponent("project.json"), atomically: true, encoding: .utf8)
                for snd in sounds {
                    guard let src = snd["path"], let rel = snd["as"], self.library.contains(file: src) else { continue }
                    let out = tmp.appendingPathComponent(rel)
                    guard out.standardizedFileURL.path.hasPrefix(tmp.path) else { continue }
                    try? fm.copyItem(at: URL(fileURLWithPath: src), to: out)
                }
                try? fm.removeItem(at: dest)
                // -0 = store, no compression (audio doesn't shrink, and the web version can open it too)
                let ok = self.run("/usr/bin/zip", ["-0", "-r", "-q", "-X", dest.path, "project.json", "sounds"], in: tmp)
                try? fm.removeItem(at: tmp)
                DispatchQueue.main.async {
                    self.js("Ohun.nativeLoading(false)")
                    if ok { self.toastJS("Saved \(dest.lastPathComponent) — send it to anyone with Ohùn"); NSWorkspace.shared.activateFileViewerSelecting([dest]) }
                    else { self.toastJS("Couldn’t pack the project") }
                }
            }
        }
    }

    /// Unpacks a .ohun into ~/Music/Ohun Library/Shared/<name>, adds it to the library and opens it as a project.
    func importOhun(_ url: URL) {
        js("Ohun.nativeLoading(true, 'Opening shared project…')")
        DispatchQueue.global(qos: .userInitiated).async {
            let fm = FileManager.default
            let base = fm.homeDirectoryForCurrentUser.appendingPathComponent("Music/Ohun Library/Shared", isDirectory: true)
            try? fm.createDirectory(at: base, withIntermediateDirectories: true)
            let stem = url.deletingPathExtension().lastPathComponent
            var dest = base.appendingPathComponent(stem, isDirectory: true), n = 1
            while fm.fileExists(atPath: dest.path) { n += 1; dest = base.appendingPathComponent("\(stem) \(n)", isDirectory: true) }
            let ok = self.run("/usr/bin/ditto", ["-x", "-k", url.path, dest.path])
            let mf = dest.appendingPathComponent("project.json")
            guard ok, let data = try? Data(contentsOf: mf),
                  let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                try? fm.removeItem(at: dest)
                DispatchQueue.main.async { self.js("Ohun.nativeLoading(false)"); self.toastJS("That file couldn’t be opened as an Ohùn project") }
                return
            }
            let name = (j["name"] as? String) ?? stem
            let folder = dest.lastPathComponent
            // lift the sounds out of the inner "sounds" folder so the library shows them straight under the project's name
            let inner = dest.appendingPathComponent("sounds", isDirectory: true)
            for f in (try? fm.contentsOfDirectory(atPath: inner.path)) ?? [] {
                try? fm.moveItem(at: inner.appendingPathComponent(f), to: dest.appendingPathComponent(f))
            }
            if ((try? fm.contentsOfDirectory(atPath: inner.path)) ?? []).isEmpty { try? fm.removeItem(at: inner) }
            let rels = ((j["sounds"] as? [[String: Any]]) ?? []).compactMap { $0["file"] as? String }
                .map { f -> String in f.hasPrefix("sounds/") && !fm.fileExists(atPath: inner.path) ? String(f.dropFirst(7)) : f }
                .map { "\(folder)/\($0)" }
            let follow = "Ohun.importedProject(\(self.jsonString([name])).slice(0)[0], \(self.jsonString(rels)))"
            DispatchQueue.main.async {
                self.library.add(dest.path)
                self.sendLibrary(then: follow)
            }
        }
    }

    enum Armed { case file(URL), clip(String) }
    var armed: Armed?
    var downPoint = NSPoint.zero
    let prepDir: URL = {
        let u = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Ohun/Prepared", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }()
    func safeName(_ n: String?) -> String { ((n ?? "clip.wav") as NSString).lastPathComponent.replacingOccurrences(of: ":", with: "_") }

    /// The page cuts the selected part as soon as a selection is made, so it is ready before any drag starts.
    func writePrepared(_ m: [String: Any]) {
        guard let b = m["data"] as? String, let data = Data(base64Encoded: b) else { return }
        try? data.write(to: prepDir.appendingPathComponent(safeName(m["name"] as? String)))
    }
    /// Cut parts go to ~/Music/Ohun Clips when dragged, so editing apps that link to them never lose the file.
    func resolve(_ a: Armed) -> URL? {
        switch a {
        case .file(let u): return u
        case .clip(let name):
            let src = prepDir.appendingPathComponent(safeName(name)), dst = clipsDir.appendingPathComponent(safeName(name))
            guard FileManager.default.fileExists(atPath: src.path) else { return nil }
            try? FileManager.default.removeItem(at: dst)
            do { try FileManager.default.copyItem(at: src, to: dst) } catch { return nil }
            return dst
        }
    }

    func saveAs(name: String, write: @escaping (URL) throws -> Void) {
        let p = NSSavePanel()
        p.nameFieldStringValue = name
        p.beginSheetModal(for: window) { r in
            guard r == .OK, let u = p.url else { return }
            do { try write(u) } catch { NSSound.beep() }
        }
    }

    // MARK: dragging files out
    func startDrag(_ url: URL, event ev: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: url as NSURL)
        let icon = NSWorkspace.shared.icon(forFile: url.path)
        icon.size = NSSize(width: 48, height: 48)
        let pt = web.convert(ev.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: pt.x - 24, y: pt.y - 24, width: 48, height: 48), contents: icon)
        let session = web.beginDraggingSession(with: [item], event: ev, source: self)
        session.animatesToStartingPositionsOnCancelOrFail = true
    }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        js("window.dispatchEvent(new Event('ohun-dragended'))")
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? .copy : []
    }

    // MARK: alert / confirm / prompt for the page
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK")
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert()
        let parts = message.components(separatedBy: "\n\n")
        a.messageText = parts[0]; if parts.count > 1 { a.informativeText = parts.dropFirst().joined(separator: "\n\n") }
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = prompt
        let tf = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24)); tf.stringValue = defaultText ?? ""
        a.accessoryView = tf
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = tf
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn ? tf.stringValue : nil) }
    }

    // MARK: menu (Edit menu makes copy/paste work in the search box)
    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let app = NSMenu()
        app.addItem(withTitle: "About Ohùn", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Add Folder…", action: #selector(addFolder), keyEquivalent: "o")
        app.addItem(withTitle: "Open Shared Project…", action: #selector(openShared), keyEquivalent: "O")
        app.addItem(withTitle: "Open Clips Folder", action: #selector(openClips), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Ohùn", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Ohùn", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Find", action: #selector(focusSearch), keyEquivalent: "f")
        editItem.submenu = edit

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        winItem.submenu = win
        NSApp.mainMenu = main
    }
    @objc func openShared() { js("document.querySelector('#openProj').click()") }
    @objc func addFolder() { js("document.querySelector('#addLib').click()") }
    @objc func openClips() { NSWorkspace.shared.open(clipsDir) }
    @objc func focusSearch() { js("document.querySelector('#q').focus()") }
    @objc func reload() { web.reload() }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
