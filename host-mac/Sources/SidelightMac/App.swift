import AppKit
import Darwin
import WebKit

final class DropWebView: WKWebView {
    var onOpen: ((String) -> Void)?

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        registerForDraggedTypes([.fileURL])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        return .copy
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: nil) as? [URL],
              let url = urls.first else { return false }
        let ext = url.pathExtension.lowercased()
        guard ext == "md" || ext == "markdown" else { return false }
        onOpen?(url.path)
        return true
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: DropWebView!
    private var server: HTTPServer!
    private let store = HostStore.shared
    private var allowClose = false
    private var closePending = false
    private var closeTimer: Timer?
    private var gitBusy = false
    private let gitQueue = DispatchQueue(label: "com.sidelight.git", qos: .userInitiated)

    private var pendingPaths: [String] = []
    private var booted = false

    static var appVersion: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "unknown"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let root = Bundle.main.resourceURL?.appendingPathComponent("www").path
            ?? (FileManager.default.currentDirectoryPath as NSString).appendingPathComponent("dist")
        let indexURL = ((root as NSString).appendingPathComponent("index.html"))
        if !FileManager.default.fileExists(atPath: indexURL) {
            let alert = NSAlert()
            alert.messageText = "Sidelight 启动失败"
            alert.informativeText = "缺少前端资源：\(indexURL)。请用 host-mac/build.sh 重新打包。"
            alert.alertStyle = .critical
            alert.addButton(withTitle: "退出")
            alert.runModal()
            exit(1)
        }

        server = HTTPServer(root: root)
        do {
            try server.start()
        } catch {
            // 端口被占：优先激活已有实例，绝不静默开第二个窗口
            if activateExistingInstance() { exit(0) }
            showError("无法在 127.0.0.1:47821 启动本地服务：\(error)。可能已有一个 Sidelight 在运行。")
            exit(1)
        }

        buildMenu()
        buildWindow()
        booted = true

        let queued = pendingPaths
        pendingPaths = []
        for path in queued { loadPath(path) }

        let args = CommandLine.arguments.dropFirst()
        if let path = args.first(where: { !$0.hasPrefix("-") }), FileManager.default.fileExists(atPath: path) {
            loadPath(path)
        }
    }

    private func buildWindow() {
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        controller.add(self, name: "sidelight")
        let script = "window.__sidelightReceive = function (p) { window.dispatchEvent(new CustomEvent('sidelight-host', { detail: p })); };"
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = controller

        webView = DropWebView(frame: .zero, configuration: config)
        webView.onOpen = { [weak self] path in self?.openPath(path) }

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Sidelight"
        window.delegate = self
        window.contentView = webView
        webView.frame = window.contentView?.bounds ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
        webView.autoresizingMask = [.width, .height]
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        if let url = URL(string: "http://127.0.0.1:47821/index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    private func buildMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        let aboutItem = NSMenuItem(title: "关于 Sidelight", action: #selector(showAbout(_:)), keyEquivalent: "")
        aboutItem.target = self
        appMenu.addItem(aboutItem)
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "退出 Sidelight", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let fileItem = NSMenuItem()
        mainMenu.addItem(fileItem)
        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(withTitle: "打开…", action: #selector(openDocument(_:)), keyEquivalent: "o")

        let recentItem = NSMenuItem()
        recentItem.title = "打开最近"
        let recentMenu = NSMenu(title: "打开最近")
        for item in store.recentItems() {
            let entry = NSMenuItem(title: "\(item.name)  —  \(item.dir)", action: #selector(openRecent(_:)), keyEquivalent: "")
            entry.representedObject = item.path
            recentMenu.addItem(entry)
        }
        if recentMenu.items.isEmpty {
            recentMenu.addItem(withTitle: "没有最近打开", action: nil, keyEquivalent: "")
        }
        recentItem.submenu = recentMenu
        fileMenu.addItem(recentItem)
        fileMenu.addItem(NSMenuItem.separator())
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileItem.submenu = fileMenu

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "Edit")
        // 全部 target = nil，走 first responder；undo:/redo: 由 WKWebView 的 undoManager 处理，
        // 不额外给网页发快捷键事件（否则 Cmd+C 会触发两次）。
        editMenu.addItem(makeMenuItem("撤销", "undo:", "z"))
        editMenu.addItem(makeMenuItem("重做", "redo:", "Z"))
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(makeMenuItem("剪切", "cut:", "x"))
        editMenu.addItem(makeMenuItem("拷贝", "copy:", "c"))
        editMenu.addItem(makeMenuItem("粘贴", "paste:", "v"))
        editMenu.addItem(makeMenuItem("全选", "selectAll:", "a"))
        editItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    private func rebuildRecentMenu() {
        guard let fileMenu = NSApp.mainMenu?.items.compactMap({ $0.submenu }).first(where: { $0.title == "File" }) else { return }
        guard let recentItem = fileMenu.items.first(where: { $0.title == "打开最近" }) else { return }
        let recentMenu = NSMenu(title: "打开最近")
        for item in store.recentItems() {
            let entry = NSMenuItem(title: "\(item.name)  —  \(item.dir)", action: #selector(openRecent(_:)), keyEquivalent: "")
            entry.representedObject = item.path
            recentMenu.addItem(entry)
        }
        if recentMenu.items.isEmpty {
            recentMenu.addItem(withTitle: "没有最近打开", action: nil, keyEquivalent: "")
        }
        recentItem.submenu = recentMenu
    }

    private func makeMenuItem(_ title: String, _ action: String, _ key: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: Selector((action)), keyEquivalent: key)
        item.target = nil
        return item
    }

    @objc private func openDocument(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.allowedFileTypes = ["md", "markdown"]
        if panel.runModal() == .OK, let url = panel.url {
            openPath(url.path)
        }
    }

    @objc private func openRecent(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        openPath(path)
    }

    private func openPath(_ path: String) {
        guard booted else {
            pendingPaths.append(path)
            return
        }
        // Finder、原生菜单和拖入都可能绕过页面的切换确认。
        readDirty { [weak self] dirty in
            guard let self = self else { return }
            guard dirty == "0", !self.closePending else {
                self.showError("当前文档还不能切换，请先保存改动，再打开其他文件。")
                return
            }
            self.loadPath(path)
        }
    }

    private func loadPath(_ path: String) {
        do {
            try store.open(path: path)
            let docName = (store.docJSON()?["fileName"] as? String) ?? "Sidelight"
            window.title = "\(docName) — Sidelight"
            rebuildRecentMenu()
            webView.reload()
            revealWindow()
        } catch let error as HostError {
            showError("打不开这个文件（\(error.rawValue)）。")
        } catch {
            showError("打不开这个文件。")
        }
    }

    private func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Sidelight"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    private func revealWindow() {
        guard booted else { return }
        NSApp.activate(ignoringOtherApps: true)
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }

    private func openPaths(_ paths: [String]) {
        let files = paths.filter { ["md", "markdown"].contains(($0 as NSString).pathExtension.lowercased()) }
        guard let path = files.first else { return }
        openPath(path)
        revealWindow()
    }

    private func activateExistingInstance() -> Bool {
        guard let id = Bundle.main.bundleIdentifier, !id.isEmpty else { return false }
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: id)
            .filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        guard let other = others.first else { return false }
        _ = other.activate(options: [.activateAllWindows])
        return true
    }

    // Finder 双击 .md（Apple Event）
    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        openPaths(filenames)
        sender.reply(toOpenOrPrint: .success)
    }

    // 其它应用/命令行送来的 URL
    func application(_ application: NSApplication, open urls: [URL]) {
        openPaths(urls.map { $0.path })
    }

    // Dock 点击 / 再次启动：恢复并置前已有窗口
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        revealWindow()
        return true
    }

    @objc private func showAbout(_ sender: Any?) {
        let alert = NSAlert()
        alert.messageText = "Sidelight \(Self.appVersion)"
        alert.informativeText = "版本 \(Self.appVersion)\nmacOS \(ProcessInfo.processInfo.operatingSystemVersionString)"
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "sidelight", let body = message.body as? [String: Any] else { return }
        guard let type = body["type"] as? String else { return }
        let id = body["id"] as? String ?? UUID().uuidString

        switch type {
        case "doc-reload":
            do {
                let doc = try store.reload(docId: body["docId"] as? String ?? "")
                send(["v": 1, "type": "doc-reload-result", "id": id, "ok": true, "doc": doc])
            } catch {
                send(["v": 1, "type": "doc-reload-result", "id": id, "ok": false,
                      "error": (error as? HostError)?.rawValue ?? "IO"])
            }
        case "save":
            let text = body["text"] as? String ?? ""
            if let error = store.save(text: text) {
                send(["v": 1, "type": "save-result", "id": id, "ok": false, "error": error])
            } else if let meta = store.docJSON() {
                send(["v": 1, "type": "save-result", "id": id, "ok": true,
                      "bytes": meta["size"] as? Int ?? 0, "mtime": meta["mtime"] as? Int64 ?? 0])
            } else {
                send(["v": 1, "type": "save-result", "id": id, "ok": false, "error": "IO"])
            }

        case "annotations-save":
            guard body["path"] == nil, body["fileName"] == nil, body["file"] == nil,
                  let text = body["text"] as? String else {
                send(["v": 1, "type": "annotations-save-result", "id": id, "ok": false, "error": "BAD_REQUEST"])
                return
            }
            let (error, mtime, bytes) = store.saveAnnotations(text: text)
            if let error = error {
                send(["v": 1, "type": "annotations-save-result", "id": id, "ok": false, "error": error])
            } else {
                send(["v": 1, "type": "annotations-save-result", "id": id, "ok": true, "bytes": bytes, "mtime": mtime])
            }

        case "draft-save":
            let text = body["text"] as? String ?? ""
            let (error, mtime, bytes) = store.saveDraft(text: text)
            if let error = error {
                send(["v": 1, "type": "draft-save-result", "id": id, "ok": false, "error": error])
            } else {
                send(["v": 1, "type": "draft-save-result", "id": id, "ok": true, "bytes": bytes, "mtime": mtime])
            }

        case "draft-clear":
            if let error = store.clearDraft() {
                send(["v": 1, "type": "draft-clear-result", "id": id, "ok": false, "error": error])
            } else {
                send(["v": 1, "type": "draft-clear-result", "id": id, "ok": true])
            }

        case "open-recent":
            let seq = (body["seq"] as? NSNumber)?.int64Value ?? -1
            guard let item = store.item(id: id), item.seq == seq else {
                send(["v": 1, "type": "open-recent-result", "id": id, "ok": false, "error": "STALE"])
                return
            }
            do {
                try store.open(path: item.path)
                webView.reload()
                send(["v": 1, "type": "open-recent-result", "id": id, "ok": true])
            } catch let error as HostError {
                send(["v": 1, "type": "open-recent-result", "id": id, "ok": false, "error": error.rawValue])
            } catch {
                send(["v": 1, "type": "open-recent-result", "id": id, "ok": false, "error": "IO"])
            }

        case "recent-remove":
            let seq = (body["seq"] as? NSNumber)?.int64Value ?? -1
            if let error = store.removeRecent(id: id, seq: seq) {
                send(["v": 1, "type": "recent-remove-result", "id": id, "ok": false, "error": error])
            } else {
                rebuildRecentMenu()
                send(["v": 1, "type": "recent-remove-result", "id": id, "ok": true])
            }

        case "recent-clear":
            if let error = store.clearRecent() {
                send(["v": 1, "type": "recent-clear-result", "id": id, "ok": false, "error": error])
            } else {
                rebuildRecentMenu()
                send(["v": 1, "type": "recent-clear-result", "id": id, "ok": true])
            }

        case "recent-restore":
            if let error = store.restoreRecent() {
                send(["v": 1, "type": "recent-restore-result", "id": id, "ok": false, "error": error])
            } else {
                rebuildRecentMenu()
                send(["v": 1, "type": "recent-restore-result", "id": id, "ok": true])
            }

        case "openExternal":
            // 来源链接：只允许绝对 http/https 地址，交给系统默认浏览器打开
            let raw = body["url"] as? String ?? ""
            if raw.isEmpty || raw.utf8.count > 4096 {
                send(["v": 1, "type": "open-result", "id": id, "ok": false, "error": "INVALID_URL"])
                return
            }
            guard let url = URL(string: raw),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  let host = url.host, !host.isEmpty else {
                send(["v": 1, "type": "open-result", "id": id, "ok": false, "error": "INVALID_URL"])
                return
            }
            if NSWorkspace.shared.open(url) {
                send(["v": 1, "type": "open-result", "id": id, "ok": true])
            } else {
                send(["v": 1, "type": "open-result", "id": id, "ok": false, "error": "OPEN_FAILED"])
            }

        case "git-inspect", "git-init", "git-commit", "git-pull", "git-push":
            handleGitMessage(type: type, id: id, body: body)

        case "close-answer":
            handleCloseAnswer(body)

        case "workspace-open", "workspace-restore", "workspace-restore-last", "workspace-list", "workspace-read", "workspace-write", "workspace-create", "workspace-delete", "workspace-recycle", "workspace-rename", "workspace-stat", "workspace-same", "workspace-touch":
            send(MacWorkspace.handle(type: type, id: id, body: body))

        case "forget":
            store.forget()
            closePending = false

        default:
            break
        }
    }

    private func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__sidelightReceive(\(json))", completionHandler: nil)
    }

    // MARK: local Git

    private func handleGitMessage(type: String, id: String, body: [String: Any]) {
        let responseType = "\(type)-result"
        let allowed = ["git-inspect", "git-init", "git-commit", "git-pull", "git-push"]
        guard allowed.contains(type) else {
            send(MacGit.reply(type: type, id: id, outcome: MacGitOutcome(error: "BAD_REQUEST")))
            return
        }
        // 只读 token，不读 body 里的 path / command / remote / args 之类字段；目标只能是当前工作区根。
        let token = body["token"] as? String
        guard let root = MacWorkspaceStore.shared.root(for: token), !root.isEmpty else {
            send(MacGit.reply(type: type, id: id, outcome: MacGitOutcome(error: "BAD_TOKEN")))
            return
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: root, isDirectory: &isDir), isDir.boolValue else {
            send(MacGit.reply(type: type, id: id, outcome: MacGitOutcome(error: "WORKSPACE_GONE", detailRoot: root)))
            return
        }
        guard !gitBusy else {
            send(MacGit.reply(type: type, id: id, outcome: MacGitOutcome(error: "BUSY", detailRoot: root)))
            return
        }
        gitBusy = true
        let message: String? = type == "git-commit" ? body["message"] as? String : nil
        gitQueue.async { [weak self] in
            let outcome = MacGit.perform(type: type, workspaceRoot: root, message: message)
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.gitBusy = false
                self.send(MacGit.reply(type: type, id: id, outcome: outcome))
            }
        }
    }

    // MARK: close guard

    private func readDirty(_ completion: @escaping (String) -> Void) {
        guard let webView = webView else { completion("unknown"); return }
        webView.evaluateJavaScript("(window.__slState===undefined?-1:(window.__slState.dirty?1:0))") { value, _ in
            if let number = value as? NSNumber { completion(number.intValue == 0 ? "0" : "1") }
            else { completion("unknown") }
        }
    }

    private func sendCloseRequest() {
        guard !closePending else { return }
        closePending = true
        send(["v": 1, "type": "close-request"])
        closeTimer?.invalidate()
        closeTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
            self?.closePending = false
            self?.closeTimer = nil
        }
    }

    private func handleCloseAnswer(_ body: [String: Any]) {
        closeTimer?.invalidate()
        closeTimer = nil
        let action = body["action"] as? String ?? ""
        switch action {
        case "cancel":
            closePending = false
        case "workspace-close":
            allowClose = true
            closePending = false
            window.performClose(nil)
        case "discard":
            _ = store.clearDraft()
            allowClose = true
            closePending = false
            window.performClose(nil)
        case "save-draft":
            let text = body["text"] as? String ?? ""
            let (error, _, _) = store.saveDraft(text: text)
            if error == nil {
                allowClose = true
                closePending = false
                window.performClose(nil)
            } else {
                closePending = false
                showError("草稿写入失败（\(error ?? "IO")）。窗口保持打开，请先「另存为」。")
            }
        default:
            closePending = false
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if allowClose { return true }
        if closePending { return false }
        readDirty { [weak self] dirty in
            guard let self = self else { return }
            if dirty == "0" {
                self.allowClose = true
                sender.close()
            } else {
                self.sendCloseRequest()
            }
        }
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if allowClose { return .terminateNow }
        if closePending { return .terminateCancel }
        readDirty { [weak self] dirty in
            guard let self = self else { return }
            if dirty == "0" {
                self.allowClose = true
                sender.terminate(nil)
            } else {
                self.sendCloseRequest()
            }
        }
        return .terminateCancel
    }
}

// MARK: - Local Git helper（工作区 token 版）

private struct MacGitProcessResult {
    let exitCode: Int32
    let stdout: String
    let stderr: String
    let stdoutTruncated: Bool
    let stderrTruncated: Bool
    let timedOut: Bool
    let notFound: Bool
}

private final class MacGitCapture {
    private let lock = NSLock()
    private let limit: Int
    private var data = Data()
    private var truncated = false

    init(limit: Int) {
        self.limit = limit
    }

    func append(_ chunk: Data) {
        lock.lock()
        defer { lock.unlock() }
        let space = max(0, limit - data.count)
        if space > 0 {
            data.append(contentsOf: chunk.prefix(space))
        }
        if chunk.count > space {
            truncated = true
        }
    }

    func snapshot() -> (text: String, truncated: Bool) {
        lock.lock()
        defer { lock.unlock() }
        return (String(data: data, encoding: .utf8) ?? "", truncated)
    }
}

private struct MacGitStatus {
    let branch: String?
    let branchState: String
    let upstream: String?
    let upstreamGone: Bool
    let ahead: Int
    let behind: Int
    let files: [[String: Any]]
    let conflicts: [[String: Any]]
    let staged: [[String: Any]]
    let modified: [[String: Any]]
    let untracked: [[String: Any]]
}

private struct MacGitOutcome {
    let error: String?
    let detail: String?
    let extra: [String: Any]?
    let detailRoot: String?

    init(error: String? = nil, detail: String? = nil, extra: [String: Any]? = nil, detailRoot: String? = nil) {
        self.error = error
        self.detail = detail
        self.extra = extra
        self.detailRoot = detailRoot
    }
}

/// 只调用本机 Git（`/usr/bin/env git`），参数按数组直接传给 Process（不经过 shell）。
/// 目标只能是当前工作区：页面只发 workspace token，宿主从 MacWorkspaceStore 解析根路径；
/// 不接受页面传路径、命令、远程地址或参数。不打包、不下载、不安装 Git；认证交给系统 Git 凭据管理器。
private enum MacGit {
    static let timeoutMs = 30_000
    static let maxOutputBytes = 512 * 1024
    static let maxDetailChars = 2400
    static let maxMessageLength = 4096

    static func runGit(_ workingDirectory: String, _ arguments: [String]) -> MacGitProcessResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git"] + arguments
        process.currentDirectoryURL = URL(fileURLWithPath: workingDirectory, isDirectory: true)
        var environment = ProcessInfo.processInfo.environment
        // 宿主环境里的 GIT_DIR 之类变量不能把目标改到别处；目标只能是 workingDirectory（当前工作区）。
        for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE"] {
            environment.removeValue(forKey: key)
        }
        environment["GIT_TERMINAL_PROMPT"] = "0"
        environment["LC_ALL"] = "C"
        environment["LANG"] = "C"
        // Finder 启动的 App 常只有最小 PATH；把 Homebrew 的常见安装位置也交给 /usr/bin/env 查找。
        environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
        process.environment = environment

        let outPipe = Pipe()
        let errPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = errPipe
        let done = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in done.signal() }
        do {
            try process.run()
        } catch {
            return MacGitProcessResult(
                exitCode: -1, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false,
                timedOut: false, notFound: true
            )
        }

        let outCapture = MacGitCapture(limit: maxOutputBytes)
        let errCapture = MacGitCapture(limit: maxOutputBytes)
        let readers = DispatchGroup()
        let outHandle = outPipe.fileHandleForReading
        let errHandle = errPipe.fileHandleForReading
        readers.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            drain(outHandle, into: outCapture)
            readers.leave()
        }
        readers.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            drain(errHandle, into: errCapture)
            readers.leave()
        }

        let firstWait = done.wait(timeout: .now() + .milliseconds(timeoutMs))
        var timedOut = false
        var exitCode: Int32 = -1
        if firstWait == .timedOut {
            timedOut = true
            if process.isRunning {
                process.terminate()
                if done.wait(timeout: .now() + .seconds(2)) == .timedOut && process.isRunning {
                    kill(process.processIdentifier, SIGKILL)
                    _ = done.wait(timeout: .now() + .seconds(1))
                }
            }
            if !process.isRunning {
                exitCode = process.terminationStatus
            }
        } else {
            exitCode = process.terminationStatus
        }
        // 子进程结束后管道关闭；即使超时终止，最多再等读线程 3 秒，不让宿主永久挂起。
        _ = readers.wait(timeout: .now() + .seconds(3))
        let out = outCapture.snapshot()
        let err = errCapture.snapshot()
        var notFound = false
        let probe = err.text + out.text
        if probe.contains("git: No such file") || probe.contains("No developer tools were found")
            || probe.contains("command line developer tools") || probe.contains("git not installed") {
            notFound = true
        }
        return MacGitProcessResult(
            exitCode: exitCode,
            stdout: String(out.text.trimmingPrefix("\u{FEFF}")),
            stderr: err.text,
            stdoutTruncated: out.truncated,
            stderrTruncated: err.truncated,
            timedOut: timedOut,
            notFound: notFound
        )
    }

    private static func drain(_ handle: FileHandle, into capture: MacGitCapture) {
        defer { try? handle.close() }
        while true {
            let chunk: Data?
            do {
                chunk = try handle.read(upToCount: 8192)
            } catch {
                break
            }
            guard let chunk = chunk, !chunk.isEmpty else { break }
            capture.append(chunk)
        }
    }

    static func normalizePath(_ path: String) -> String {
        var text = URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL.path
        while text.count > 1 && text.hasSuffix("/") { text.removeLast() }
        return text
    }

    static func pathsEqual(_ a: String, _ b: String) -> Bool {
        return normalizePath(a).lowercased() == normalizePath(b).lowercased()
    }

    static func repoDisplayName(_ root: String) -> String {
        let name = URL(fileURLWithPath: root, isDirectory: true).lastPathComponent
        return name.isEmpty || name == "/" ? "Git 仓库" : name
    }

    /// 仅改 `.git/info/exclude`（`--git-path` 兼容 linked worktree），不改 `.gitignore`。
    /// 返回 nil 表示已经存在有效规则或追加成功；否则返回中文详情并阻止提交。
    static func ensureSidelightExcluded(repoRoot: String) -> String? {
        let result = runGit(repoRoot, ["rev-parse", "--git-path", "info/exclude"])
        if result.notFound { return "未找到 Git。" }
        if result.timedOut { return "读取 .git/info/exclude 路径超时。" }
        if result.exitCode != 0 || result.stdoutTruncated {
            return combine(result) ?? "Git 没有返回 info/exclude 路径。"
        }
        let relative = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !relative.isEmpty else { return "Git 没有返回 info/exclude 路径。" }
        let base = URL(fileURLWithPath: repoRoot, isDirectory: true)
        let excludeURL = relative.hasPrefix("/")
            ? URL(fileURLWithPath: relative)
            : URL(fileURLWithPath: relative, relativeTo: base)
        let path = excludeURL.standardizedFileURL.path
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: excludeURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            var existing = ""
            if fm.fileExists(atPath: path) {
                existing = try String(contentsOf: URL(fileURLWithPath: path), encoding: .utf8)
            }
            for line in existing.components(separatedBy: .newlines) {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed == ".sidelight/" || trimmed == ".sidelight" || trimmed == "/.sidelight/" || trimmed == "/.sidelight" {
                    return nil
                }
            }
            if !fm.fileExists(atPath: path) {
                guard fm.createFile(atPath: path, contents: Data()) else { return "无法创建 .git/info/exclude。" }
            }
            let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
            defer { try? handle.close() }
            let prefix = (!existing.isEmpty && !existing.hasSuffix("\n")) ? "\n" : ""
            try handle.seekToEnd()
            try handle.write(contentsOf: Data((prefix + ".sidelight/\n").utf8))
            return nil
        } catch {
            return "写入 .git/info/exclude 失败：\(error.localizedDescription)"
        }
    }

    static func sanitizeDetail(_ raw: String?, repoRoot: String? = nil) -> String? {
        guard let raw = raw else { return nil }
        var text = raw
            .replacingOccurrences(of: "\0", with: "")
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        // URL 内嵌的 user:password/token 不回显；只保留远程地址的协议、主机和路径。
        if let regex = try? NSRegularExpression(pattern: "([A-Za-z][A-Za-z0-9+.-]*://)[^\\s/@]+@", options: []) {
            let range = NSRange(text.startIndex..<text.endIndex, in: text)
            text = regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: "$1***@")
        }
        // 回包只给仓库名与相对状态；诊断文本里偶然出现的仓库根绝对路径也替换掉。
        if let root = repoRoot, !root.isEmpty {
            var trimmed = root
            while trimmed.count > 1 && trimmed.hasSuffix("/") { trimmed.removeLast() }
            text = text.replacingOccurrences(of: trimmed, with: "<仓库>", options: [.caseInsensitive])
            let slashRoot = trimmed.replacingOccurrences(of: "\\", with: "/")
            if slashRoot != trimmed {
                text = text.replacingOccurrences(of: slashRoot, with: "<仓库>", options: [.caseInsensitive])
            }
        }
        if text.count > maxDetailChars {
            text = String(text.prefix(maxDetailChars)) + "\n…"
        }
        return text
    }

    private static func combine(_ result: MacGitProcessResult) -> String? {
        let stdout = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        let stderr = result.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
        if stderr.isEmpty && stdout.isEmpty { return nil }
        if stderr.isEmpty { return stdout }
        if stdout.isEmpty { return stderr }
        return stderr + "\n" + stdout
    }

    private static func startFailure(_ result: MacGitProcessResult) -> String? {
        if result.notFound { return "GIT_NOT_FOUND" }
        if result.timedOut { return "TIMEOUT" }
        return nil
    }

    static func reply(type: String, id: String, outcome: MacGitOutcome) -> [String: Any] {
        var payload: [String: Any] = ["v": 1, "type": "\(type)-result", "id": id, "ok": outcome.error == nil]
        if let error = outcome.error { payload["error"] = error }
        if let safe = sanitizeDetail(outcome.detail, repoRoot: outcome.detailRoot) { payload["detail"] = safe }
        if let extra = outcome.extra {
            for (key, value) in extra { payload[key] = value }
        }
        return payload
    }

    // 识别当前位置所在的仓库；不是仓库返回 NOT_A_REPO（inspect 用它给 isRepo=false）。
    private static func probeRepository(_ startDir: String) -> (root: String?, bare: Bool, error: String?, detail: String?) {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: startDir, isDirectory: &isDir), isDir.boolValue else {
            return (nil, false, "WORKSPACE_GONE", nil)
        }
        let top = runGit(startDir, ["rev-parse", "--show-toplevel"])
        if top.notFound { return (nil, false, "GIT_NOT_FOUND", nil) }
        if top.timedOut { return (nil, false, "TIMEOUT", nil) }
        if top.stdoutTruncated { return (nil, false, "OUTPUT_TOO_LARGE", nil) }
        if top.exitCode == 0 {
            let raw = top.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
            if !raw.isEmpty {
                let full = normalizePath(raw)
                var dir: ObjCBool = false
                if FileManager.default.fileExists(atPath: full, isDirectory: &dir), dir.boolValue {
                    return (full, false, nil, nil)
                }
                return (nil, false, "NOT_A_REPO", nil)
            }
        }
        let topDetail = top.exitCode != 0 ? combine(top) : nil
        // 工作区本身可能是裸仓库（没有工作树，--show-toplevel 会失败）。
        let bareProbe = runGit(startDir, ["rev-parse", "--is-bare-repository"])
        if bareProbe.notFound { return (nil, false, "GIT_NOT_FOUND", nil) }
        if bareProbe.timedOut { return (nil, false, "TIMEOUT", nil) }
        if bareProbe.stdoutTruncated { return (nil, false, "OUTPUT_TOO_LARGE", nil) }
        if bareProbe.exitCode == 0 && bareProbe.stdout.trimmingCharacters(in: .whitespacesAndNewlines) == "true" {
            let dirPath = normalizePath(startDir)
            var dir: ObjCBool = false
            if FileManager.default.fileExists(atPath: dirPath, isDirectory: &dir), dir.boolValue {
                return (dirPath, true, nil, nil)
            }
        }
        return (nil, false, "NOT_A_REPO", topDetail)
    }

    private static func requireWorktreeRoot(_ workspaceRoot: String) -> (error: String?, detail: String?, root: String?) {
        let probe = probeRepository(workspaceRoot)
        if let probeError = probe.error { return (probeError, probe.detail, nil) }
        if probe.bare { return ("BARE_REPO", nil, nil) }
        guard let repoRoot = probe.root else { return ("NOT_A_REPO", nil, nil) }
        if !pathsEqual(repoRoot, workspaceRoot) { return ("INSIDE_PARENT_REPO", nil, nil) }
        return (nil, nil, workspaceRoot)
    }

    private static func readRemotes(_ repoRoot: String) -> (remotes: [String], error: String?, detail: String?) {
        let result = runGit(repoRoot, ["remote"])
        if result.notFound { return ([], "GIT_NOT_FOUND", nil) }
        if result.timedOut { return ([], "TIMEOUT", nil) }
        if result.stdoutTruncated { return ([], "OUTPUT_TOO_LARGE", nil) }
        if result.exitCode != 0 { return ([], "GIT_FAILED", combine(result)) }
        var remotes: [String] = []
        for line in result.stdout.components(separatedBy: .newlines) {
            let name = line.trimmingCharacters(in: .whitespaces)
            if !name.isEmpty { remotes.append(name) }
        }
        return (remotes, nil, nil)
    }

    // 只读检查：一次返回安装情况、仓库信息、分支/同步、进行中的合并状态、文件分组与远程列表。
    private static func inspect(workspaceRoot: String) -> MacGitOutcome {
        var extra: [String: Any] = [
            "installed": false,
            "isRepo": false,
            "workspaceName": MacWorkspace.displayName(workspaceRoot),
        ]
        let version = runGit(workspaceRoot, ["--version"])
        if version.notFound { return MacGitOutcome(extra: extra, detailRoot: workspaceRoot) }
        if version.timedOut { return MacGitOutcome(error: "TIMEOUT", detailRoot: workspaceRoot) }
        extra["installed"] = true

        let probe = probeRepository(workspaceRoot)
        if let probeError = probe.error {
            if probeError == "NOT_A_REPO" {
                extra["isRepo"] = false
                extra["insideParent"] = false
                extra["bare"] = false
                return MacGitOutcome(detail: probe.detail, extra: extra, detailRoot: workspaceRoot)
            }
            if probeError == "GIT_NOT_FOUND" {
                extra["installed"] = false
                return MacGitOutcome(extra: extra, detailRoot: workspaceRoot)
            }
            return MacGitOutcome(error: probeError, detail: probe.detail, extra: extra, detailRoot: workspaceRoot)
        }
        guard let repoRoot = probe.root else {
            return MacGitOutcome(extra: extra, detailRoot: workspaceRoot)
        }
        let bare = probe.bare
        let insideParent = !bare && !pathsEqual(repoRoot, workspaceRoot)
        extra["isRepo"] = true
        extra["bare"] = bare
        extra["insideParent"] = insideParent
        extra["repoName"] = repoDisplayName(repoRoot)
        extra["branch"] = NSNull()
        extra["branchState"] = "unknown"
        extra["upstream"] = NSNull()
        extra["upstreamGone"] = false
        extra["ahead"] = 0
        extra["behind"] = 0
        extra["merging"] = false
        extra["rebasing"] = false
        extra["cherryPicking"] = false
        extra["files"] = [[String: Any]]()
        extra["conflicts"] = [[String: Any]]()
        extra["staged"] = [[String: Any]]()
        extra["modified"] = [[String: Any]]()
        extra["untracked"] = [[String: Any]]()
        extra["remotes"] = [String]()

        let remoteInfo = readRemotes(repoRoot)
        if let remoteError = remoteInfo.error {
            return MacGitOutcome(error: remoteError, detail: remoteInfo.detail, extra: extra, detailRoot: repoRoot)
        }
        extra["remotes"] = remoteInfo.remotes
        if bare { return MacGitOutcome(extra: extra, detailRoot: repoRoot) }

        let statusResult = runGit(repoRoot, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"])
        if statusResult.notFound {
            extra["installed"] = false
            return MacGitOutcome(extra: extra, detailRoot: repoRoot)
        }
        if statusResult.timedOut { return MacGitOutcome(error: "TIMEOUT", extra: extra, detailRoot: repoRoot) }
        if statusResult.stdoutTruncated { return MacGitOutcome(error: "OUTPUT_TOO_LARGE", extra: extra, detailRoot: repoRoot) }
        if statusResult.exitCode != 0 {
            return MacGitOutcome(error: "GIT_FAILED", detail: combine(statusResult), extra: extra, detailRoot: repoRoot)
        }
        let parsed = parsePorcelainV2(statusResult.stdout)
        if let branch = parsed.branch { extra["branch"] = branch } else { extra["branch"] = NSNull() }
        extra["branchState"] = parsed.branchState
        if let upstream = parsed.upstream { extra["upstream"] = upstream } else { extra["upstream"] = NSNull() }
        extra["upstreamGone"] = parsed.upstreamGone
        extra["ahead"] = parsed.ahead
        extra["behind"] = parsed.behind
        extra["files"] = parsed.files
        extra["conflicts"] = parsed.conflicts
        extra["staged"] = parsed.staged
        extra["modified"] = parsed.modified
        extra["untracked"] = parsed.untracked

        // 合并/变基/拣选状态看 git 自己的元数据文件（只读）。
        let gitDirResult = runGit(repoRoot, ["rev-parse", "--git-dir"])
        if gitDirResult.notFound {
            extra["installed"] = false
            return MacGitOutcome(extra: extra, detailRoot: repoRoot)
        }
        if gitDirResult.timedOut { return MacGitOutcome(error: "TIMEOUT", extra: extra, detailRoot: repoRoot) }
        if gitDirResult.stdoutTruncated { return MacGitOutcome(error: "OUTPUT_TOO_LARGE", extra: extra, detailRoot: repoRoot) }
        if gitDirResult.exitCode != 0 {
            return MacGitOutcome(error: "GIT_FAILED", detail: combine(gitDirResult), extra: extra, detailRoot: repoRoot)
        }
        let gitDirRaw = gitDirResult.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        if !gitDirRaw.isEmpty {
            let gitDir = gitDirRaw.hasPrefix("/")
                ? normalizePath(gitDirRaw)
                : normalizePath((repoRoot as NSString).appendingPathComponent(gitDirRaw))
            let fm = FileManager.default
            extra["merging"] = fm.fileExists(atPath: (gitDir as NSString).appendingPathComponent("MERGE_HEAD"))
            extra["cherryPicking"] = fm.fileExists(atPath: (gitDir as NSString).appendingPathComponent("CHERRY_PICK_HEAD"))
            var rebaseMergeDir: ObjCBool = false
            var rebaseApplyDir: ObjCBool = false
            let hasRebaseMerge = fm.fileExists(
                atPath: (gitDir as NSString).appendingPathComponent("rebase-merge"), isDirectory: &rebaseMergeDir
            ) && rebaseMergeDir.boolValue
            let hasRebaseApply = fm.fileExists(
                atPath: (gitDir as NSString).appendingPathComponent("rebase-apply"), isDirectory: &rebaseApplyDir
            ) && rebaseApplyDir.boolValue
            extra["rebasing"] = hasRebaseMerge || hasRebaseApply
        }
        return MacGitOutcome(extra: extra, detailRoot: repoRoot)
    }

    private static func normalizeXY(_ raw: String) -> String {
        let chars = Array(raw)
        guard chars.count >= 2 else { return "  " }
        let x = chars[0] == "." ? Character(" ") : chars[0]
        let y = chars[1] == "." ? Character(" ") : chars[1]
        return String([x, y])
    }

    // `git status --porcelain=v2 --branch -z`：-z 下路径不转义，字段以 NUL 分隔。
    private static func parsePorcelainV2(_ output: String) -> MacGitStatus {
        var branch: String?
        var branchState = "unknown"
        var upstream: String?
        var upstreamGone = false
        var hasCounts = false
        var ahead = 0
        var behind = 0
        var files: [[String: Any]] = []
        var conflicts: [[String: Any]] = []
        var staged: [[String: Any]] = []
        var modified: [[String: Any]] = []
        var untracked: [[String: Any]] = []

        func addFile(_ xy: String, _ path: String, _ original: String?, conflict: Bool, isUntracked: Bool) {
            var file: [String: Any] = ["path": path, "status": xy]
            if let original = original, !original.isEmpty { file["originalPath"] = original }
            files.append(file)
            if isUntracked { untracked.append(file); return }
            if conflict { conflicts.append(file); return }
            let chars = Array(xy)
            if chars.count >= 2 {
                if chars[0] != " " { staged.append(file) }
                if chars[1] != " " { modified.append(file) }
            }
        }

        let fields = output.components(separatedBy: "\0")
        var index = 0
        while index < fields.count {
            let entry = fields[index]
            index += 1
            if entry.isEmpty { continue }
            if entry.hasPrefix("# ") {
                let line = String(entry.dropFirst(2))
                if line.hasPrefix("branch.oid ") {
                    let oid = String(line.dropFirst("branch.oid ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
                    if oid == "(initial)" { branchState = "unborn" }
                } else if line.hasPrefix("branch.head ") {
                    let head = String(line.dropFirst("branch.head ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
                    if head == "(detached)" {
                        branch = nil
                        branchState = "detached"
                    } else {
                        branch = head
                        if branchState != "unborn" { branchState = "branch" }
                    }
                } else if line.hasPrefix("branch.upstream ") {
                    upstream = String(line.dropFirst("branch.upstream ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
                } else if line.hasPrefix("branch.ab ") {
                    let rest = String(line.dropFirst("branch.ab ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
                    for part in rest.split(separator: " ") {
                        if part.hasPrefix("+") { ahead = Int(String(part.dropFirst())) ?? ahead }
                        else if part.hasPrefix("-") { behind = Int(String(part.dropFirst())) ?? behind }
                    }
                    hasCounts = true
                }
                continue
            }
            if entry.hasPrefix("? ") {
                addFile("??", String(entry.dropFirst(2)), nil, conflict: false, isUntracked: true)
                continue
            }
            if entry.hasPrefix("1 ") || entry.hasPrefix("2 ") {
                let isRename = entry.hasPrefix("2 ")
                let limit = isRename ? 10 : 9
                let parts = entry.split(separator: " ", maxSplits: limit - 1, omittingEmptySubsequences: false).map { String($0) }
                if parts.count < limit { continue }
                let xy = normalizeXY(parts[1])
                let path = parts[limit - 1]
                if path.isEmpty { continue }
                var original: String?
                if isRename {
                    if index < fields.count { original = fields[index] }
                    index += 1
                }
                addFile(xy, path, original, conflict: false, isUntracked: false)
                continue
            }
            if entry.hasPrefix("u ") {
                let parts = entry.split(separator: " ", maxSplits: 10, omittingEmptySubsequences: false).map { String($0) }
                if parts.count < 11 { continue }
                let xy = normalizeXY(parts[1])
                let path = parts[10]
                if path.isEmpty { continue }
                addFile(xy, path, nil, conflict: true, isUntracked: false)
                continue
            }
            // '!'（ignored）不请求；未知记录忽略。
        }
        // 文档：branch.ab 只在有上游且上游引用存在时出现；只有 branch.upstream 没有 branch.ab = 上游已删除。
        if let up = upstream, !up.isEmpty, !hasCounts { upstreamGone = true }
        if branchState == "unknown", let current = branch, !current.isEmpty { branchState = "branch" }
        return MacGitStatus(
            branch: branch, branchState: branchState, upstream: upstream, upstreamGone: upstreamGone,
            ahead: ahead, behind: behind, files: files, conflicts: conflicts, staged: staged,
            modified: modified, untracked: untracked
        )
    }

    private static func containsAny(_ text: String, _ needles: [String]) -> Bool {
        return needles.contains(where: { text.contains($0) })
    }

    private static func looksLikeIdentityFailure(_ lower: String) -> Bool {
        return containsAny(lower, [
            "please tell me who you are", "unable to auto-detect email address", "unable to auto-detect email",
            "author identity unknown", "committer identity unknown", "empty ident name",
            "no email was given and auto-detection is disabled",
        ])
    }

    private static func classifyRemote(_ output: String, pull: Bool) -> String {
        let lower = output.lowercased()
        if containsAny(lower, [
            "could not read username", "could not read password", "terminal prompts disabled",
            "authentication failed", "permission denied", "host key verification failed",
            "invalid username or password", "invalid username or token",
            "the requested url returned error: 401", "the requested url returned error: 403",
        ]) {
            return "AUTH_FAILED"
        }
        if containsAny(lower, [
            "could not resolve host", "unable to access", "failed to connect", "could not read from remote repository",
            "connection timed out", "network is unreachable", "could not resolve hostname",
        ]) {
            return "NETWORK_FAILED"
        }
        if pull {
            if containsAny(lower, [
                "not possible to fast-forward", "divergent branches", "need to specify how to reconcile",
                "cannot fast-forward", "would be overwritten by merge", "overwritten by merge",
            ]) {
                return "FF_ONLY_FAILED"
            }
            if containsAny(lower, [
                "no tracking information", "there is no tracking information for the current branch",
                "no upstream configured", "you are not currently on a branch",
            ]) {
                return "NO_UPSTREAM"
            }
            return "PULL_FAILED"
        }
        if containsAny(lower, [
            "no configured push destination", "no remote repository specified", "does not appear to be a git repository",
        ]) {
            return "NO_REMOTE"
        }
        if containsAny(lower, [
            "has no upstream branch", "no upstream configured", "no upstream branch", "you are not currently on a branch",
        ]) {
            return "NO_UPSTREAM"
        }
        if containsAny(lower, ["[rejected]", "non-fast-forward", "fetch first", "updates were rejected"]) {
            return "PUSH_REJECTED"
        }
        return "PUSH_FAILED"
    }

    // 只对当前工作区根：`git init`（不传 -b，遵循 init.defaultBranch）；成功后写 info/exclude。
    // 不自动提交、不加远程、不改 .gitignore；在上级仓库内拒绝初始化嵌套仓库。
    private static func initRepo(workspaceRoot: String) -> MacGitOutcome {
        let probe = probeRepository(workspaceRoot)
        if let probeError = probe.error {
            if probeError != "NOT_A_REPO" {
                return MacGitOutcome(error: probeError, detail: probe.detail, detailRoot: workspaceRoot)
            }
        } else {
            if probe.bare { return MacGitOutcome(error: "BARE_REPO", detailRoot: workspaceRoot) }
            guard let repoRoot = probe.root else { return MacGitOutcome(error: "NOT_A_REPO", detailRoot: workspaceRoot) }
            if !pathsEqual(repoRoot, workspaceRoot) {
                return MacGitOutcome(error: "INSIDE_PARENT_REPO", detailRoot: workspaceRoot)
            }
            if let excludeDetail = ensureSidelightExcluded(repoRoot: workspaceRoot) {
                return MacGitOutcome(error: "EXCLUDE_FAILED", detail: excludeDetail, detailRoot: workspaceRoot)
            }
            return MacGitOutcome(extra: ["initialized": false, "already": true, "repoName": repoDisplayName(repoRoot)], detailRoot: workspaceRoot)
        }
        let initResult = runGit(workspaceRoot, ["init"])
        if initResult.notFound { return MacGitOutcome(error: "GIT_NOT_FOUND", detailRoot: workspaceRoot) }
        if initResult.timedOut { return MacGitOutcome(error: "TIMEOUT", detailRoot: workspaceRoot) }
        if initResult.stdoutTruncated || initResult.stderrTruncated {
            return MacGitOutcome(error: "OUTPUT_TOO_LARGE", detailRoot: workspaceRoot)
        }
        if initResult.exitCode != 0 {
            return MacGitOutcome(error: "INIT_FAILED", detail: combine(initResult), detailRoot: workspaceRoot)
        }
        if let excludeDetail = ensureSidelightExcluded(repoRoot: workspaceRoot) {
            return MacGitOutcome(error: "EXCLUDE_FAILED", detail: excludeDetail, detailRoot: workspaceRoot)
        }
        return MacGitOutcome(
            extra: ["initialized": true, "already": false, "repoName": MacWorkspace.displayName(workspaceRoot)],
            detailRoot: workspaceRoot
        )
    }

    private static func commit(root: String, rawMessage: String?) -> MacGitOutcome {
        guard let rawMessage = rawMessage else { return MacGitOutcome(error: "BAD_MESSAGE", detailRoot: root) }
        let message = rawMessage
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if message.isEmpty || message.count > maxMessageLength || message.contains("\0") {
            return MacGitOutcome(error: "BAD_MESSAGE", detailRoot: root)
        }
        if let detail = ensureSidelightExcluded(repoRoot: root) {
            return MacGitOutcome(error: "EXCLUDE_FAILED", detail: detail, detailRoot: root)
        }

        // 已跟踪的 `.sidelight` 不受 info/exclude 约束：在 `git add -A` 之前拒绝，避免把缓存带进提交。
        let tracked = runGit(root, ["ls-files", "--", ".sidelight"])
        if let error = startFailure(tracked) { return MacGitOutcome(error: error, detailRoot: root) }
        if tracked.stdoutTruncated { return MacGitOutcome(error: "OUTPUT_TOO_LARGE", detailRoot: root) }
        if tracked.exitCode != 0 { return MacGitOutcome(error: "GIT_FAILED", detail: combine(tracked), detailRoot: root) }
        if !tracked.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return MacGitOutcome(error: "SIDELIGHT_TRACKED", detailRoot: root)
        }

        let add = runGit(root, ["add", "-A"])
        if let error = startFailure(add) { return MacGitOutcome(error: error, detailRoot: root) }
        if add.stdoutTruncated || add.stderrTruncated { return MacGitOutcome(error: "OUTPUT_TOO_LARGE", detailRoot: root) }
        if add.exitCode != 0 { return MacGitOutcome(error: "ADD_FAILED", detail: combine(add), detailRoot: root) }

        let committed = runGit(root, ["commit", "-m", message])
        if let error = startFailure(committed) { return MacGitOutcome(error: error, detailRoot: root) }
        if committed.exitCode != 0 {
            let output = combine(committed) ?? ""
            let lower = output.lowercased()
            if lower.contains("nothing to commit") || lower.contains("nothing added to commit")
                || lower.contains("no changes added to commit") {
                return MacGitOutcome(error: "NOTHING_TO_COMMIT", detailRoot: root)
            }
            if looksLikeIdentityFailure(lower) {
                return MacGitOutcome(error: "IDENTITY_MISSING", detail: output, detailRoot: root)
            }
            return MacGitOutcome(error: "COMMIT_FAILED", detail: output, detailRoot: root)
        }
        return MacGitOutcome(detailRoot: root)
    }

    private static func pull(root: String) -> MacGitOutcome {
        let result = runGit(root, ["pull", "--ff-only"])
        if let error = startFailure(result) { return MacGitOutcome(error: error, detailRoot: root) }
        if result.exitCode == 0 { return MacGitOutcome(detailRoot: root) }
        let output = combine(result) ?? ""
        return MacGitOutcome(error: classifyRemote(output, pull: true), detail: output, detailRoot: root)
    }

    private static func readBranchStatus(_ root: String) -> (status: MacGitStatus?, error: String?, detail: String?) {
        let result = runGit(root, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z"])
        if let error = startFailure(result) { return (nil, error, nil) }
        if result.stdoutTruncated { return (nil, "OUTPUT_TOO_LARGE", nil) }
        if result.exitCode != 0 { return (nil, "GIT_FAILED", combine(result)) }
        return (parsePorcelainV2(result.stdout), nil, nil)
    }

    // 普通 push（已有上游且上游引用存在）或首次发布：无有效上游时只在 origin / 唯一远程上
    // 执行 `git push -u <remote> <branch>`；多个远程且没有 origin 时不猜。绝不 force。
    private static func push(root: String) -> MacGitOutcome {
        let branchInfo = readBranchStatus(root)
        if let error = branchInfo.error { return MacGitOutcome(error: error, detail: branchInfo.detail, detailRoot: root) }
        guard let snapshot = branchInfo.status else { return MacGitOutcome(error: "GIT_FAILED", detailRoot: root) }
        if snapshot.branchState == "detached" || snapshot.branch == nil || (snapshot.branch ?? "").isEmpty {
            return MacGitOutcome(error: "DETACHED_HEAD", detailRoot: root)
        }
        if snapshot.branchState == "unborn" { return MacGitOutcome(error: "UNBORN_BRANCH", detailRoot: root) }
        guard let branch = snapshot.branch else { return MacGitOutcome(error: "DETACHED_HEAD", detailRoot: root) }
        let hasUpstream = snapshot.upstream != nil && !snapshot.upstreamGone
        var arguments: [String]
        if hasUpstream {
            arguments = ["push"]
        } else {
            let remoteInfo = readRemotes(root)
            if let error = remoteInfo.error { return MacGitOutcome(error: error, detail: remoteInfo.detail, detailRoot: root) }
            let remotes = remoteInfo.remotes
            var remote: String?
            if remotes.contains("origin") {
                remote = "origin"
            } else if remotes.isEmpty {
                return MacGitOutcome(error: "NO_REMOTE", detailRoot: root)
            } else if remotes.count > 1 {
                return MacGitOutcome(error: "MULTIPLE_REMOTES", detailRoot: root)
            } else {
                remote = remotes[0]
            }
            guard let remote = remote, !remote.isEmpty, !remote.hasPrefix("-"), !branch.hasPrefix("-") else {
                return MacGitOutcome(error: "BAD_REQUEST", detailRoot: root)
            }
            arguments = ["push", "-u", remote, branch]
        }
        let result = runGit(root, arguments)
        if let error = startFailure(result) { return MacGitOutcome(error: error, detailRoot: root) }
        if result.exitCode == 0 { return MacGitOutcome(detailRoot: root) }
        let output = combine(result) ?? ""
        return MacGitOutcome(error: classifyRemote(output, pull: false), detail: output, detailRoot: root)
    }

    static func perform(type: String, workspaceRoot: String, message: String?) -> MacGitOutcome {
        switch type {
        case "git-inspect":
            return inspect(workspaceRoot: workspaceRoot)
        case "git-init":
            return initRepo(workspaceRoot: workspaceRoot)
        case "git-commit":
            let checked = requireWorktreeRoot(workspaceRoot)
            if let error = checked.error { return MacGitOutcome(error: error, detail: checked.detail, detailRoot: workspaceRoot) }
            return commit(root: workspaceRoot, rawMessage: message)
        case "git-pull":
            let checked = requireWorktreeRoot(workspaceRoot)
            if let error = checked.error { return MacGitOutcome(error: error, detail: checked.detail, detailRoot: workspaceRoot) }
            return pull(root: workspaceRoot)
        case "git-push":
            let checked = requireWorktreeRoot(workspaceRoot)
            if let error = checked.error { return MacGitOutcome(error: error, detail: checked.detail, detailRoot: workspaceRoot) }
            return push(root: workspaceRoot)
        default:
            return MacGitOutcome(error: "BAD_REQUEST", detailRoot: workspaceRoot)
        }
    }
}
