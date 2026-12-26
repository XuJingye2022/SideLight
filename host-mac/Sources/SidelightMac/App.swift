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
    private var gitRepoRoot: String?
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
        for path in queued { openPath(path) }

        let args = CommandLine.arguments.dropFirst()
        if let path = args.first(where: { !$0.hasPrefix("-") }), FileManager.default.fileExists(atPath: path) {
            openPath(path)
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

        case "git-open-repo", "git-status", "git-commit", "git-pull", "git-push":
            handleGitMessage(type: type, id: id, body: body)

        case "close-answer":
            handleCloseAnswer(body)

        case "forget":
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
        let responseType = type == "git-open-repo" ? "git-repo-result" : "\(type)-result"
        guard !gitBusy else {
            sendGitResult(type: responseType, id: id, error: "BUSY", detail: nil, extra: nil)
            return
        }
        gitBusy = true

        if type == "git-open-repo" {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.canCreateDirectories = false
            panel.prompt = "选择"
            panel.message = "选择 Git 仓库"
            guard panel.runModal() == .OK, let url = panel.url else {
                finishGit(type: responseType, id: id, error: "CANCELLED", detail: nil, extra: nil)
                return
            }
            let startDir = url.path
            gitQueue.async { [weak self] in
                let resolved = MacGit.resolveRepo(startDir: startDir)
                if let root = resolved.root {
                    // 打开时先尽力写入；失败不阻止浏览，提交前会再次检查并拒绝。
                    _ = MacGit.ensureSidelightExcluded(repoRoot: root)
                }
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let error = resolved.error {
                        self.finishGit(type: responseType, id: id, error: error, detail: resolved.detail, extra: nil)
                        return
                    }
                    guard let root = resolved.root else {
                        self.finishGit(type: responseType, id: id, error: "NOT_A_REPO", detail: nil, extra: nil)
                        return
                    }
                    self.gitRepoRoot = root
                    self.finishGit(type: responseType, id: id, error: nil, detail: nil, extra: ["repoName": MacGit.repoDisplayName(root)])
                }
            }
            return
        }

        guard let root = gitRepoRoot else {
            finishGit(type: responseType, id: id, error: "NO_REPO", detail: nil, extra: nil)
            return
        }
        let message = body["message"] as? String
        gitQueue.async { [weak self] in
            let outcome = MacGit.perform(type: type, root: root, message: message)
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.finishGit(type: responseType, id: id, error: outcome.error, detail: outcome.detail, extra: outcome.extra)
            }
        }
    }

    private func finishGit(type: String, id: String, error: String?, detail: String?, extra: [String: Any]?) {
        gitBusy = false
        sendGitResult(type: type, id: id, error: error, detail: detail, extra: extra)
    }

    private func sendGitResult(type: String, id: String, error: String?, detail: String?, extra: [String: Any]?) {
        var payload: [String: Any] = ["v": 1, "type": type, "id": id, "ok": error == nil]
        if let error = error { payload["error"] = error }
        if let safe = MacGit.sanitizeDetail(detail, repoRoot: gitRepoRoot) { payload["detail"] = safe }
        if let extra = extra {
            for (key, value) in extra { payload[key] = value }
        }
        send(payload)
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

// MARK: - Local Git helper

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
    let ahead: Int
    let behind: Int
    let files: [[String: Any]]
}

private struct MacGitOutcome {
    let error: String?
    let detail: String?
    let extra: [String: Any]?
}

/// 只调用本机 Git（`/usr/bin/env git`），参数按数组直接传给 Process（不经过 shell）。
/// 仓库来自 NSOpenPanel；页面不能传仓库路径、远程地址、分支名或任意参数。
/// 应用不打包、不下载、不安装 Git；认证交给系统 Git 凭据管理器，不存 token/密码。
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

    static func resolveRepo(startDir: String) -> (root: String?, error: String?, detail: String?) {
        let result = runGit(startDir, ["rev-parse", "--show-toplevel"])
        if result.notFound { return (nil, "GIT_NOT_FOUND", nil) }
        if result.timedOut { return (nil, "TIMEOUT", nil) }
        if result.exitCode != 0 { return (nil, "NOT_A_REPO", combine(result)) }
        if result.stdoutTruncated { return (nil, "OUTPUT_TOO_LARGE", nil) }
        let raw = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return (nil, "NOT_A_REPO", nil) }
        let url = URL(fileURLWithPath: raw, isDirectory: true).standardizedFileURL
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            return (nil, "NOT_A_REPO", nil)
        }
        return (url.path, nil, nil)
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
            text = text.replacingOccurrences(of: root, with: "<仓库>", options: [.caseInsensitive])
            let slashRoot = root.replacingOccurrences(of: "\\", with: "/")
            if slashRoot != root {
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

    static func perform(type: String, root: String, message: String?) -> MacGitOutcome {
        switch type {
        case "git-status":
            return status(root: root)
        case "git-commit":
            return commit(root: root, rawMessage: message)
        case "git-pull":
            return remote(root: root, arguments: ["pull", "--ff-only"], pull: true)
        case "git-push":
            return remote(root: root, arguments: ["push"], pull: false)
        default:
            return MacGitOutcome(error: "GIT_FAILED", detail: nil, extra: nil)
        }
    }

    private static func status(root: String) -> MacGitOutcome {
        let result = runGit(root, ["status", "--porcelain=v1", "-z", "--branch", "--untracked-files=all"])
        if result.notFound { return MacGitOutcome(error: "GIT_NOT_FOUND", detail: nil, extra: nil) }
        if result.timedOut { return MacGitOutcome(error: "TIMEOUT", detail: nil, extra: nil) }
        if result.stdoutTruncated { return MacGitOutcome(error: "OUTPUT_TOO_LARGE", detail: nil, extra: nil) }
        if result.exitCode != 0 { return MacGitOutcome(error: "GIT_FAILED", detail: combine(result), extra: nil) }
        let parsed = parsePorcelain(result.stdout)
        var extra: [String: Any] = [
            "repoName": repoDisplayName(root),
            "branchState": parsed.branchState,
            "ahead": parsed.ahead,
            "behind": parsed.behind,
            "files": parsed.files,
        ]
        if let branch = parsed.branch { extra["branch"] = branch } else { extra["branch"] = NSNull() }
        if let upstream = parsed.upstream { extra["upstream"] = upstream } else { extra["upstream"] = NSNull() }
        return MacGitOutcome(error: nil, detail: nil, extra: extra)
    }

    private static func number(after word: String, in text: String) -> Int {
        guard let range = text.range(of: word + " ") else { return 0 }
        let digits = text[range.upperBound...].prefix(while: { $0.isNumber })
        return Int(String(digits)) ?? 0
    }

    private static func parsePorcelain(_ output: String) -> MacGitStatus {
        var branch: String?
        var branchState = "unknown"
        var upstream: String?
        var ahead = 0
        var behind = 0
        var files: [[String: Any]] = []
        let fields = output.components(separatedBy: "\0")
        var index = 0
        if let first = fields.first, first.hasPrefix("## ") {
            let header = String(first.dropFirst(3))
            if header.hasPrefix("No commits yet on ") {
                branchState = "unborn"
                branch = String(header.dropFirst("No commits yet on ".count))
            } else if header.hasPrefix("Initial commit on ") {
                branchState = "unborn"
                branch = String(header.dropFirst("Initial commit on ".count))
            } else if header.hasPrefix("HEAD (no branch)") {
                branchState = "detached"
            } else {
                branchState = "branch"
                var summary = header
                var tracking = ""
                if header.hasSuffix("]"), let range = header.range(of: " [", options: .backwards) {
                    summary = String(header[..<range.lowerBound])
                    tracking = String(header[range.upperBound...].dropLast())
                }
                if let range = summary.range(of: "...") {
                    branch = String(summary[..<range.lowerBound])
                    upstream = String(summary[range.upperBound...])
                } else {
                    branch = summary
                }
                ahead = number(after: "ahead", in: tracking)
                behind = number(after: "behind", in: tracking)
            }
            index = 1
        }
        while index < fields.count {
            let entry = fields[index]
            index += 1
            if entry.isEmpty { continue }
            if entry.count < 4 { continue }
            let xy = String(entry.prefix(2))
            let third = entry[entry.index(entry.startIndex, offsetBy: 2)]
            if third != " " { continue }
            let path = String(entry.dropFirst(3))
            var originalPath: String?
            if xy.contains("R") || xy.contains("C") {
                if index < fields.count { originalPath = fields[index] }
                index += 1
            }
            var file: [String: Any] = ["path": path, "status": xy]
            if let originalPath = originalPath, !originalPath.isEmpty {
                file["originalPath"] = originalPath
            }
            files.append(file)
        }
        return MacGitStatus(
            branch: branch, branchState: branchState, upstream: upstream,
            ahead: ahead, behind: behind, files: files
        )
    }

    private static func commit(root: String, rawMessage: String?) -> MacGitOutcome {
        guard let rawMessage = rawMessage else { return MacGitOutcome(error: "BAD_MESSAGE", detail: nil, extra: nil) }
        let message = rawMessage
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if message.isEmpty || message.count > maxMessageLength || message.contains("\0") {
            return MacGitOutcome(error: "BAD_MESSAGE", detail: nil, extra: nil)
        }
        if let detail = ensureSidelightExcluded(repoRoot: root) {
            return MacGitOutcome(error: "EXCLUDE_FAILED", detail: detail, extra: nil)
        }

        // 已跟踪的 `.sidelight` 不受 info/exclude 约束：在 `git add -A` 之前拒绝，避免把缓存带进提交。
        let tracked = runGit(root, ["ls-files", "--", ".sidelight"])
        if let error = startFailure(tracked) { return MacGitOutcome(error: error, detail: nil, extra: nil) }
        if tracked.stdoutTruncated { return MacGitOutcome(error: "OUTPUT_TOO_LARGE", detail: nil, extra: nil) }
        if tracked.exitCode != 0 { return MacGitOutcome(error: "GIT_FAILED", detail: combine(tracked), extra: nil) }
        if !tracked.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return MacGitOutcome(error: "SIDELIGHT_TRACKED", detail: nil, extra: nil)
        }

        let add = runGit(root, ["add", "-A"])
        if let error = startFailure(add) { return MacGitOutcome(error: error, detail: nil, extra: nil) }
        if add.exitCode != 0 { return MacGitOutcome(error: "ADD_FAILED", detail: combine(add), extra: nil) }

        let committed = runGit(root, ["commit", "-m", message])
        if let error = startFailure(committed) { return MacGitOutcome(error: error, detail: nil, extra: nil) }
        if committed.exitCode != 0 {
            let output = combine(committed) ?? ""
            let lower = output.lowercased()
            if lower.contains("nothing to commit") || lower.contains("nothing added to commit")
                || lower.contains("no changes added to commit") {
                return MacGitOutcome(error: "NOTHING_TO_COMMIT", detail: nil, extra: nil)
            }
            return MacGitOutcome(error: "COMMIT_FAILED", detail: output, extra: nil)
        }
        return MacGitOutcome(error: nil, detail: nil, extra: nil)
    }

    private static func containsAny(_ text: String, _ needles: [String]) -> Bool {
        return needles.contains(where: { text.contains($0) })
    }

    private static func classifyRemote(_ output: String, pull: Bool) -> String {
        let lower = output.lowercased()
        if containsAny(lower, [
            "could not read username", "could not read password", "terminal prompts disabled",
            "authentication failed", "permission denied", "host key verification failed",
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

    private static func remote(root: String, arguments: [String], pull: Bool) -> MacGitOutcome {
        let result = runGit(root, arguments)
        if let error = startFailure(result) { return MacGitOutcome(error: error, detail: nil, extra: nil) }
        if result.exitCode == 0 { return MacGitOutcome(error: nil, detail: nil, extra: nil) }
        let output = combine(result) ?? ""
        return MacGitOutcome(error: classifyRemote(output, pull: pull), detail: output, extra: nil)
    }
}
