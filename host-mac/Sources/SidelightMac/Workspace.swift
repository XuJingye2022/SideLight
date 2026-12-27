import AppKit
import Darwin
import Foundation

// 宿主工作区（macOS）：与 Windows host/Program.cs 的 workspace-* 协议同构。
// 页面只拿随机 token；根路径只存在宿主内存与 Application Support/Sidelight/workspaces.json。
// 页面只能发固定 type + 工作区相对路径；宿主逐段校验、canonicalize 到根内、拒绝符号链接与越界。
// 本文件在 Windows 上不能编译，只有静态检查（UNVERIFIED）。

enum MacWorkspaceLimit {
    static let maxFileBytes = 24 * 1024 * 1024
    static let maxListEntries = 5000
    static let maxPathLength = 1024
    static let maxRemembered = 8
}

struct MacWorkspaceSavedEntry: Codable {
    var token: String
    var path: String
}

struct MacWorkspaceSavedLast: Codable {
    var root: String
    var token: String
    var path: String
}

struct MacWorkspaceSavedFile: Codable {
    var v: Int
    var items: [MacWorkspaceSavedEntry]
    var last: MacWorkspaceSavedLast?
}

final class MacWorkspaceStore {
    static let shared = MacWorkspaceStore()
    private let fm = FileManager.default
    private let lock = NSRecursiveLock()
    private var roots: [String: String] = [:]
    private var order: [String] = []
    private var last: MacWorkspaceSavedLast?
    private var stateDir: String?

    private init() {
        stateDir = MacWorkspaceStore.resolveStateDir()
        load()
    }

    private static func resolveStateDir() -> String? {
        let fm = FileManager.default
        if let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let dir = base.appendingPathComponent("Sidelight", isDirectory: true).path
            if makeWritable(fm, dir) { return dir }
        }
        let temp = NSTemporaryDirectory() + "Sidelight"
        if makeWritable(fm, temp) { return temp }
        return nil
    }

    private static func makeWritable(_ fm: FileManager, _ dir: String) -> Bool {
        do {
            try fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let probe = (dir as NSString).appendingPathComponent(".ws-probe-\(UUID().uuidString)")
            try "1".write(toFile: probe, atomically: true, encoding: .utf8)
            try? fm.removeItem(atPath: probe)
            return true
        } catch {
            return false
        }
    }

    private var stateFile: String? {
        guard let dir = stateDir else { return nil }
        return (dir as NSString).appendingPathComponent("workspaces.json")
    }

    private func load() {
        guard let file = stateFile, fm.fileExists(atPath: file), let data = fm.contents(atPath: file) else { return }
        guard let saved = try? JSONDecoder().decode(MacWorkspaceSavedFile.self, from: data) else { return }
        for item in saved.items {
            guard MacWorkspaceStore.isValidToken(item.token), !item.path.isEmpty, roots[item.token] == nil else { continue }
            if order.count >= MacWorkspaceLimit.maxRemembered { break }
            roots[item.token] = item.path
            order.append(item.token)
        }
        // last 独立于最近 8 个 token 的淘汰；坏掉的 last 只忽略它自己。
        if let savedLast = saved.last,
           MacWorkspaceStore.isValidToken(savedLast.token),
           !savedLast.root.isEmpty, savedLast.root.hasPrefix("/") {
            var path = savedLast.path
            if MacWorkspace.validateRelative(path, allowRoot: true) != nil { path = "" }
            let record = MacWorkspaceSavedLast(root: savedLast.root, token: savedLast.token, path: path)
            last = record
            roots[record.token] = record.root
        }
    }

    private func persist() {
        guard let file = stateFile else { return }
        var items: [MacWorkspaceSavedEntry] = []
        for token in order {
            guard let path = roots[token] else { continue }
            items.append(MacWorkspaceSavedEntry(token: token, path: path))
        }
        guard let data = try? JSONEncoder().encode(MacWorkspaceSavedFile(v: 1, items: items, last: last)) else { return }
        try? data.write(to: URL(fileURLWithPath: file), options: .atomic)
    }

    static func isValidToken(_ token: String?) -> Bool {
        guard let token = token, token.count == 64 else { return false }
        for scalar in token.unicodeScalars {
            let value = scalar.value
            let hex = (value >= 48 && value <= 57) || (value >= 97 && value <= 102) || (value >= 65 && value <= 70)
            if !hex { return false }
        }
        return true
    }

    static func newToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        var generator = SystemRandomNumberGenerator()
        for index in bytes.indices {
            bytes[index] = UInt8.random(in: 0...255, using: &generator)
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    func register(root: String) -> String {
        lock.lock()
        defer { lock.unlock() }
        let token = MacWorkspaceStore.newToken()
        rememberLocked(token: token, root: root)
        last = MacWorkspaceSavedLast(root: root, token: token, path: "")
        persist()
        return token
    }

    // 记最近 8 个 token；last token 不参与淘汰，并始终保留在 roots 里以便恢复。
    private func rememberLocked(token: String, root: String) {
        roots[token] = root
        order.removeAll { $0 == token }
        order.insert(token, at: 0)
        while order.count > MacWorkspaceLimit.maxRemembered {
            var dropIndex = order.count - 1
            while dropIndex >= 0, order[dropIndex] == last?.token { dropIndex -= 1 }
            if dropIndex < 0 { break }
            let drop = order.remove(at: dropIndex)
            if drop != last?.token { roots.removeValue(forKey: drop) }
        }
        if let pinned = last, roots[pinned.token] == nil {
            roots[pinned.token] = pinned.root
        }
    }

    func root(for token: String?) -> String? {
        lock.lock()
        defer { lock.unlock() }
        guard let token = token, MacWorkspaceStore.isValidToken(token) else { return nil }
        return roots[token]
    }

    func snapshotLast() -> MacWorkspaceSavedLast? {
        lock.lock()
        defer { lock.unlock() }
        return last
    }

    func clearLast() {
        lock.lock()
        defer { lock.unlock() }
        last = nil
        persist()
    }

    // restore-last 成功后把 last token 放回最近表（已在表里也移到最前），不改 last。
    func reinstateLast() {
        lock.lock()
        defer { lock.unlock() }
        guard let record = last else { return }
        rememberLocked(token: record.token, root: record.root)
    }

    @discardableResult
    func touch(token: String, root: String, path: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard MacWorkspaceStore.isValidToken(token) else { return false }
        rememberLocked(token: token, root: root)
        last = MacWorkspaceSavedLast(root: root, token: token, path: path)
        persist()
        return true
    }
}

enum MacWorkspace {
    private static let fm = FileManager.default

    static func reply(type: String, id: String, error: String?, extra: [String: Any] = [:]) -> [String: Any] {
        var payload: [String: Any] = ["v": 1, "type": "\(type)-result", "id": id, "ok": error == nil]
        if let error = error { payload["error"] = error }
        for (key, value) in extra { payload[key] = value }
        return payload
    }

    static func displayName(_ root: String) -> String {
        let name = (root as NSString).lastPathComponent
        if name.isEmpty || name == "/" { return "本地磁盘" }
        return name
    }

    static func mtimeMs(_ path: String) -> Int64 {
        guard let attrs = try? fm.attributesOfItem(atPath: path),
              let date = attrs[.modificationDate] as? Date else { return 0 }
        return Int64(date.timeIntervalSince1970 * 1000)
    }

    static func mapError(_ error: Error) -> String {
        let ns = error as NSError
        if ns.domain == NSCocoaErrorDomain {
            switch ns.code {
            case 4, 260: return "NOT_FOUND"
            case 516: return "EXISTS"
            case 513, 257, 642: return "NOT_ALLOWED"
            case 640: return "DISK_FULL"
            default: break
            }
        }
        if ns.domain == NSPOSIXErrorDomain {
            switch Int32(ns.code) {
            case EACCES, EPERM, EROFS: return "NOT_ALLOWED"
            case ENOENT: return "NOT_FOUND"
            case EEXIST: return "EXISTS"
            case ENOSPC, EDQUOT: return "DISK_FULL"
            case ENOTEMPTY: return "DIRECTORY_NOT_EMPTY"
            case EISDIR: return "NOT_A_FILE"
            case ENOTDIR: return "NOT_A_DIRECTORY"
            default: break
            }
        }
        return "IO"
    }

    // 返回 nil 表示合法；否则为错误码（语法校验）。
    static func validateRelative(_ rel: String, allowRoot: Bool) -> String? {
        if rel.isEmpty { return allowRoot ? nil : "INVALID_PATH" }
        if rel.count > MacWorkspaceLimit.maxPathLength { return "INVALID_PATH" }
        if rel.hasPrefix("/") || rel.hasSuffix("/") { return "INVALID_PATH" }
        for part in rel.components(separatedBy: "/") {
            if part.isEmpty || part.utf8.count > 255 { return "INVALID_PATH" }
            if part == "." || part == ".." { return "INVALID_PATH" }
            if part.hasSuffix(".") || part.hasSuffix(" ") { return "INVALID_PATH" }
            for scalar in part.unicodeScalars {
                let value = scalar.value
                if value < 0x20 || value == 0x7f { return "INVALID_PATH" }
                if value == 0x2f || value == 0x5c || value == 0x3a { return "INVALID_PATH" }
            }
        }
        return nil
    }

    // canonicalize 到 root 内，逐段拒绝符号链接（不跟随链接）。
    static func resolve(root: String, rel: String, allowRoot: Bool) -> (path: String?, error: String?) {
        if let bad = validateRelative(rel, allowRoot: allowRoot) { return (nil, bad) }
        let rootURL = URL(fileURLWithPath: root, isDirectory: true).standardizedFileURL
        let rootPath = rootURL.path
        if rel.isEmpty { return (rootPath, nil) }
        let candidate = rootURL.appendingPathComponent(rel, isDirectory: false).standardizedFileURL
        let prefix = rootPath.hasSuffix("/") ? rootPath : rootPath + "/"
        guard candidate.path.hasPrefix(prefix) else { return (nil, "INVALID_PATH") }
        var walk = rootPath
        for part in rel.components(separatedBy: "/") {
            walk = (walk as NSString).appendingPathComponent(part)
            if (try? fm.destinationOfSymbolicLink(atPath: walk)) != nil { return (nil, "SYMLINK") }
            if !fm.fileExists(atPath: walk) { break }
        }
        return (candidate.path, nil)
    }

    // 入口：AppDelegate 收到 workspace-* 消息后在主线程调用；返回完整回包（AppDelegate.send）。
    static func handle(type: String, id: String, body: [String: Any]) -> [String: Any] {
        if type == "workspace-open" { return handleOpen(type: type, id: id) }
        if type == "workspace-restore-last" { return handleRestoreLast(type: type, id: id) }
        guard let token = body["token"] as? String, let root = MacWorkspaceStore.shared.root(for: token) else {
            return reply(type: type, id: id, error: "BAD_TOKEN")
        }
        switch type {
        case "workspace-restore":
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: root, isDirectory: &isDir), isDir.boolValue else {
                return reply(type: type, id: id, error: "WORKSPACE_GONE")
            }
            return reply(type: type, id: id, error: nil, extra: ["token": token, "name": displayName(root), "workspaceId": HostStore.stableId(root)])
        case "workspace-touch": return touch(type: type, id: id, root: root, token: token, body: body)
        case "workspace-list": return list(type: type, id: id, root: root, body: body)
        case "workspace-read": return read(type: type, id: id, root: root, body: body)
        case "workspace-write": return write(type: type, id: id, root: root, body: body)
        case "workspace-create": return create(type: type, id: id, root: root, body: body)
        case "workspace-recycle": return recycle(type: type, id: id, root: root, body: body)
        case "workspace-delete": return remove(type: type, id: id, root: root, body: body)
        case "workspace-rename": return rename(type: type, id: id, root: root, body: body)
        case "workspace-stat": return statEntry(type: type, id: id, root: root, body: body)
        case "workspace-same": return same(type: type, id: id, root: root, body: body)
        default: return reply(type: type, id: id, error: "BAD_REQUEST")
        }
    }

    // workspace-restore-last：不需要 token。目录不在时清失效 last（先落盘再回包）；正文由页面保留。
    private static func handleRestoreLast(type: String, id: String) -> [String: Any] {
        guard let record = MacWorkspaceStore.shared.snapshotLast() else {
            return reply(type: type, id: id, error: "NO_LAST_WORKSPACE")
        }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: record.root, isDirectory: &isDir), isDir.boolValue else {
            MacWorkspaceStore.shared.clearLast()
            return reply(type: type, id: id, error: "WORKSPACE_GONE")
        }
        MacWorkspaceStore.shared.reinstateLast()
        return reply(type: type, id: id, error: nil, extra: [
            "token": record.token,
            "name": displayName(record.root),
            "workspaceId": HostStore.stableId(record.root),
            "path": record.path,
        ])
    }

    // workspace-touch：token/root 由 handle 校验；path 必须是工作区内相对路径（空允许）。
    private static func touch(type: String, id: String, root: String, token: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String else { return reply(type: type, id: id, error: "BAD_REQUEST") }
        if let bad = validateRelative(rel, allowRoot: true) { return reply(type: type, id: id, error: bad) }
        let resolved = resolve(root: root, rel: rel, allowRoot: true)
        guard resolved.path != nil else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        MacWorkspaceStore.shared.touch(token: token, root: root, path: rel)
        return reply(type: type, id: id, error: nil)
    }

    private static func handleOpen(type: String, id: String) -> [String: Any] {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        panel.prompt = "选择"
        panel.message = "选择工作区文件夹"
        guard panel.runModal() == .OK, let url = panel.url else {
            return reply(type: type, id: id, error: "CANCELLED")
        }
        let root = url.standardizedFileURL.path
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: root, isDirectory: &isDir), isDir.boolValue else {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        let token = MacWorkspaceStore.shared.register(root: root)
        return reply(type: type, id: id, error: nil, extra: ["token": token, "name": displayName(root), "workspaceId": HostStore.stableId(root)])
    }

    private static func isSymlink(_ path: String) -> Bool {
        return (try? fm.destinationOfSymbolicLink(atPath: path)) != nil
    }

    private static func list(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String else { return reply(type: type, id: id, error: "BAD_REQUEST") }
        let resolved = resolve(root: root, rel: rel, allowRoot: true)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: full, isDirectory: &isDir) else {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        if !isDir.boolValue { return reply(type: type, id: id, error: "NOT_A_DIRECTORY") }
        var entries: [[String: Any]] = []
        do {
            let names = try fm.contentsOfDirectory(atPath: full)
            if names.count > MacWorkspaceLimit.maxListEntries { return reply(type: type, id: id, error: "TOO_MANY_ENTRIES") }
            for name in names {
                let child = (full as NSString).appendingPathComponent(name)
                if isSymlink(child) { continue }
                let attrs = try? fm.attributesOfItem(atPath: child)
                let itemType = attrs?[.type] as? FileAttributeType
                let isDirectory = itemType == .typeDirectory
                entries.append(["name": name, "kind": isDirectory ? "directory" : "file"])
            }
        } catch {
            return reply(type: type, id: id, error: mapError(error))
        }
        entries.sort { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
        return reply(type: type, id: id, error: nil, extra: ["entries": entries])
    }

    private static func read(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String, let encoding = body["encoding"] as? String,
              encoding == "text" || encoding == "base64" else {
            return reply(type: type, id: id, error: "BAD_REQUEST")
        }
        let resolved = resolve(root: root, rel: rel, allowRoot: false)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: full, isDirectory: &isDir), isDir.boolValue {
            return reply(type: type, id: id, error: "NOT_A_FILE")
        }
        do {
            let attrs = try fm.attributesOfItem(atPath: full)
            let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
            if size > MacWorkspaceLimit.maxFileBytes { return reply(type: type, id: id, error: "TOO_LARGE") }
            let before = mtimeMs(full)
            let data = try Data(contentsOf: URL(fileURLWithPath: full))
            guard data.count == size, mtimeMs(full) == before else {
                return reply(type: type, id: id, error: "PATH_CHANGED")
            }
            if data.count > MacWorkspaceLimit.maxFileBytes { return reply(type: type, id: id, error: "TOO_LARGE") }
            let payload: String
            if encoding == "text" {
                var text = String(decoding: data, as: UTF8.self)
                if text.hasPrefix("\u{FEFF}") { text.removeFirst() }
                payload = text
            } else {
                payload = data.base64EncodedString()
            }
            return reply(type: type, id: id, error: nil, extra: [
                "encoding": encoding, "data": payload, "size": data.count, "mtime": before,
            ])
        } catch {
            return reply(type: type, id: id, error: mapError(error))
        }
    }

    private static func write(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String, let encoding = body["encoding"] as? String,
              let payload = body["data"] as? String, encoding == "text" || encoding == "base64" else {
            return reply(type: type, id: id, error: "BAD_REQUEST")
        }
        let resolved = resolve(root: root, rel: rel, allowRoot: false)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: full, isDirectory: &isDir), isDir.boolValue {
            return reply(type: type, id: id, error: "NOT_A_FILE")
        }
        var bytes: Data
        if encoding == "text" {
            bytes = Data(payload.utf8)
        } else {
            if payload.utf8.count > (MacWorkspaceLimit.maxFileBytes / 3 + 1) * 4 + 4 {
                return reply(type: type, id: id, error: "TOO_LARGE")
            }
            guard let decoded = Data(base64Encoded: payload) else {
                return reply(type: type, id: id, error: "BAD_REQUEST")
            }
            bytes = decoded
        }
        if bytes.count > MacWorkspaceLimit.maxFileBytes { return reply(type: type, id: id, error: "TOO_LARGE") }
        let parent = (full as NSString).deletingLastPathComponent
        var parentIsDir: ObjCBool = false
        if parent.isEmpty || !fm.fileExists(atPath: parent, isDirectory: &parentIsDir) || !parentIsDir.boolValue {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        if fm.fileExists(atPath: full) && !fm.isWritableFile(atPath: full) {
            return reply(type: type, id: id, error: "NOT_ALLOWED")
        }
        do {
            if let raw = body["expectedMtime"] {
                guard let expected = raw as? NSNumber else {
                    return reply(type: type, id: id, error: "BAD_REQUEST")
                }
                guard fm.fileExists(atPath: full), mtimeMs(full) == expected.int64Value else {
                    return reply(type: type, id: id, error: "PATH_CHANGED")
                }
            }
            // Data.write(.atomic) 写同目录临时文件后原子替换。
            try bytes.write(to: URL(fileURLWithPath: full), options: .atomic)
            return reply(type: type, id: id, error: nil, extra: ["size": bytes.count, "mtime": mtimeMs(full)])
        } catch {
            return reply(type: type, id: id, error: mapError(error))
        }
    }

    private static func create(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String, let kind = body["kind"] as? String,
              kind == "file" || kind == "directory" else {
            return reply(type: type, id: id, error: "BAD_REQUEST")
        }
        let resolved = resolve(root: root, rel: rel, allowRoot: false)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        var isDir: ObjCBool = false
        let exists = fm.fileExists(atPath: full, isDirectory: &isDir)
        let parent = (full as NSString).deletingLastPathComponent
        var parentIsDir: ObjCBool = false
        let parentOk = !parent.isEmpty && fm.fileExists(atPath: parent, isDirectory: &parentIsDir) && parentIsDir.boolValue
        if kind == "directory" {
            if exists && !isDir.boolValue { return reply(type: type, id: id, error: "NOT_A_DIRECTORY") }
            if !exists {
                if !parentOk { return reply(type: type, id: id, error: "NOT_FOUND") }
                do {
                    try fm.createDirectory(atPath: full, withIntermediateDirectories: false)
                } catch {
                    return reply(type: type, id: id, error: mapError(error))
                }
            }
            return reply(type: type, id: id, error: nil, extra: ["kind": "directory"])
        }
        let exclusive = body["exclusive"] as? Bool == true
        if exists && exclusive { return reply(type: type, id: id, error: "EXISTS") }
        if exists && isDir.boolValue { return reply(type: type, id: id, error: "NOT_A_FILE") }
        if !exists {
            if !parentOk { return reply(type: type, id: id, error: "NOT_FOUND") }
            let fd = Darwin.open(full, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o666))
            if fd >= 0 {
                Darwin.close(fd)
            } else {
                let code = errno
                if code != EEXIST || exclusive {
                    return reply(type: type, id: id, error: mapError(NSError(domain: NSPOSIXErrorDomain, code: Int(code))))
                }
                guard fm.fileExists(atPath: full, isDirectory: &isDir), !isDir.boolValue, !isSymlink(full) else {
                    return reply(type: type, id: id, error: "NOT_A_FILE")
                }
            }
        }
        var extra: [String: Any] = ["kind": "file"]
        if exclusive { extra["created"] = true }
        return reply(type: type, id: id, error: nil, extra: extra)
    }

    private static func recycle(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String else { return reply(type: type, id: id, error: "BAD_REQUEST") }
        let resolved = resolve(root: root, rel: rel, allowRoot: false)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: full, isDirectory: &isDir) else { return reply(type: type, id: id, error: "NOT_FOUND") }
        guard !isDir.boolValue else { return reply(type: type, id: id, error: "NOT_A_FILE") }
        let url = URL(fileURLWithPath: full)
        guard ["md", "markdown"].contains(url.pathExtension.lowercased()) else {
            return reply(type: type, id: id, error: "NOT_ALLOWED")
        }
        do {
            try fm.trashItem(at: url, resultingItemURL: nil)
            return reply(type: type, id: id, error: nil)
        } catch {
            return reply(type: type, id: id, error: "RECYCLE_UNAVAILABLE")
        }
    }

    private static func remove(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String else { return reply(type: type, id: id, error: "BAD_REQUEST") }
        let resolved = resolve(root: root, rel: rel, allowRoot: false)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        let recursive = (body["recursive"] as? Bool) ?? ((body["recursive"] as? NSNumber)?.boolValue ?? false)
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: full, isDirectory: &isDir) else {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        do {
            if isDir.boolValue {
                if recursive {
                    try removeTree(full)
                } else {
                    let children = try fm.contentsOfDirectory(atPath: full)
                    if !children.isEmpty { return reply(type: type, id: id, error: "DIRECTORY_NOT_EMPTY") }
                    try fm.removeItem(atPath: full)
                }
            } else {
                try fm.removeItem(atPath: full)
            }
        } catch {
            return reply(type: type, id: id, error: mapError(error))
        }
        return reply(type: type, id: id, error: nil)
    }

    // 递归删除：符号链接只删链接本身，不进入目标（路径前缀已挡；这里防目录里的子链接）。
    private static func removeTree(_ path: String) throws {
        if isSymlink(path) {
            try fm.removeItem(atPath: path)
            return
        }
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue {
            let children = try fm.contentsOfDirectory(atPath: path)
            for child in children {
                let childPath = (path as NSString).appendingPathComponent(child)
                if isSymlink(childPath) {
                    try fm.removeItem(atPath: childPath)
                } else {
                    try removeTree(childPath)
                }
            }
        }
        try fm.removeItem(atPath: path)
    }

    private static func rename(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let fromRel = body["from"] as? String, let toRel = body["to"] as? String else {
            return reply(type: type, id: id, error: "BAD_REQUEST")
        }
        let resolvedFrom = resolve(root: root, rel: fromRel, allowRoot: false)
        guard let src = resolvedFrom.path else { return reply(type: type, id: id, error: resolvedFrom.error ?? "INVALID_PATH") }
        let resolvedTo = resolve(root: root, rel: toRel, allowRoot: false)
        guard let dst = resolvedTo.path else { return reply(type: type, id: id, error: resolvedTo.error ?? "INVALID_PATH") }
        var srcIsDir: ObjCBool = false
        guard fm.fileExists(atPath: src, isDirectory: &srcIsDir) else {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        if srcIsDir.boolValue {
            let srcPrefix = (src.hasSuffix("/") ? src : src + "/").lowercased()
            let dstPrefix = (dst.hasSuffix("/") ? dst : dst + "/").lowercased()
            if dstPrefix.hasPrefix(srcPrefix) { return reply(type: type, id: id, error: "INVALID_PATH") }
        }
        if src.lowercased() == dst.lowercased() {
            if src == dst { return reply(type: type, id: id, error: nil) }
            // 仅大小写改名：临时名两步（默认 APFS 大小写不敏感）
            let parent = (src as NSString).deletingLastPathComponent
            let temp = (parent as NSString).appendingPathComponent(".sidelight-case-\(UUID().uuidString)")
            do {
                try fm.moveItem(atPath: src, toPath: temp)
                do {
                    try fm.moveItem(atPath: temp, toPath: dst)
                } catch {
                    try? fm.moveItem(atPath: temp, toPath: src)
                    throw error
                }
            } catch {
                return reply(type: type, id: id, error: mapError(error))
            }
            return reply(type: type, id: id, error: nil)
        }
        let parent = (dst as NSString).deletingLastPathComponent
        var parentIsDir: ObjCBool = false
        if parent.isEmpty || !fm.fileExists(atPath: parent, isDirectory: &parentIsDir) || !parentIsDir.boolValue {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        if fm.fileExists(atPath: dst) { return reply(type: type, id: id, error: "EXISTS") }
        do {
            try fm.moveItem(atPath: src, toPath: dst)
        } catch {
            return reply(type: type, id: id, error: mapError(error))
        }
        return reply(type: type, id: id, error: nil)
    }

    private static func statEntry(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let rel = body["path"] as? String else { return reply(type: type, id: id, error: "BAD_REQUEST") }
        let resolved = resolve(root: root, rel: rel, allowRoot: true)
        guard let full = resolved.path else { return reply(type: type, id: id, error: resolved.error ?? "INVALID_PATH") }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: full, isDirectory: &isDir) else {
            return reply(type: type, id: id, error: "NOT_FOUND")
        }
        if isDir.boolValue {
            return reply(type: type, id: id, error: nil, extra: ["kind": "directory", "size": 0, "mtime": 0])
        }
        var size = 0
        if let attrs = try? fm.attributesOfItem(atPath: full), let number = attrs[.size] as? NSNumber {
            size = number.intValue
        }
        return reply(type: type, id: id, error: nil, extra: ["kind": "file", "size": size, "mtime": mtimeMs(full)])
    }

    private struct FileIdentity {
        let device: dev_t
        let inode: ino_t
    }

    private static func fileIdentity(_ path: String) -> FileIdentity? {
        var info = Darwin.stat()
        let result = path.withCString { pointer in lstat(pointer, &info) }
        if result != 0 { return nil }
        return FileIdentity(device: info.st_dev, inode: info.st_ino)
    }

    private static func same(type: String, id: String, root: String, body: [String: Any]) -> [String: Any] {
        guard let aRel = body["a"] as? String, let bRel = body["b"] as? String else {
            return reply(type: type, id: id, error: "BAD_REQUEST")
        }
        let resolvedA = resolve(root: root, rel: aRel, allowRoot: true)
        guard let a = resolvedA.path else { return reply(type: type, id: id, error: resolvedA.error ?? "INVALID_PATH") }
        let resolvedB = resolve(root: root, rel: bRel, allowRoot: true)
        guard let b = resolvedB.path else { return reply(type: type, id: id, error: resolvedB.error ?? "INVALID_PATH") }
        var isSame = a == b
        if !isSame, let idA = fileIdentity(a), let idB = fileIdentity(b) {
            isSame = idA.device == idB.device && idA.inode == idB.inode
        }
        return reply(type: type, id: id, error: nil, extra: ["same": isSame])
    }
}
