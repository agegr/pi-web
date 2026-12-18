// Pi Web.app: a menu bar shell around the pi-web launcher (bin/pi-web.js).
// It has no Dock icon (LSUIElement): the page, in a browser tab or as an
// installed PWA, is the one window people use, so it is the one icon.
//
// The bundle carries a payload (Node.js + the installed npm package). It is
// copied once per payload id into Application Support and run from there: the
// server writes into its own .next (bin/rotate-preview-secrets.js), which must
// never happen inside the signed bundle, and a translocated or read-only
// bundle could not take the write at all.

import AppKit

let appName = "Pi Web"
let defaultPort = "30141"

/// Text in the user's macOS language, from the bundle's <lang>.lproj/Localizable.strings
/// (the languages of Pi Web's own interface). The app name is never translated.
func L(_ key: String, _ args: String...) -> String {
    let format = NSLocalizedString(key, comment: "")
    return args.isEmpty ? format : String(format: format, arguments: args)
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var server: Process?
    private var statusItem: NSStatusItem?
    private var quitting = false
    private var port = defaultPort
    private var logURL: URL!

    private var serverURL: URL { URL(string: "http://127.0.0.1:\(port)")! }

    func applicationDidFinishLaunching(_ notification: Notification) {
        port = ProcessInfo.processInfo.environment["PORT"] ?? defaultPort
        if isPortInUse(port) {
            portInUse()
            return
        }
        buildStatusItem()
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let runtime = try self.prepareRuntime()
                DispatchQueue.main.async {
                    do { try self.startServer(runtime: runtime) } catch { self.fail(error.localizedDescription) }
                }
            } catch {
                DispatchQueue.main.async { self.fail(error.localizedDescription) }
            }
        }
    }

    // MARK: Port

    /// Something already answers on the port: most often a Pi Web that is
    /// running already (this app, or `pi-web` from npm), so offer to open it.
    private func isPortInUse(_ port: String) -> Bool {
        guard let number = UInt16(port), number > 0 else { return false }
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = number.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        return withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
    }

    private func portInUse() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = L("port.inUse.title", port)
        alert.informativeText = L("port.inUse.detail")
        alert.addButton(withTitle: L("port.inUse.open"))
        alert.addButton(withTitle: L("button.quit"))
        if alert.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.open(serverURL) }
        quitting = true
        NSApp.terminate(nil)
    }

    // MARK: Runtime

    private func prepareRuntime() throws -> URL {
        let fm = FileManager.default
        guard let payload = Bundle.main.resourceURL?.appendingPathComponent("payload"),
              let id = try? String(contentsOf: payload.appendingPathComponent("payload-id"), encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines),
              !id.isEmpty
        else { throw LaunchError(L("error.payloadMissing")) }

        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent(appName).appendingPathComponent("runtime")
        let target = support.appendingPathComponent(id)
        let marker = target.appendingPathComponent(".complete")
        if fm.fileExists(atPath: marker.path) { return target }

        try fm.createDirectory(at: support, withIntermediateDirectories: true)
        let staging = support.appendingPathComponent(".staging-\(ProcessInfo.processInfo.processIdentifier)")
        try? fm.removeItem(at: staging)
        // APFS clones the files, so this costs little disk and little time.
        try fm.copyItem(at: payload, to: staging)
        clearQuarantine(staging)
        try? fm.removeItem(at: target)
        try fm.moveItem(at: staging, to: target)
        try Data().write(to: marker)

        // Older payloads are never run again.
        for entry in (try? fm.contentsOfDirectory(atPath: support.path)) ?? [] where entry != id {
            try? fm.removeItem(at: support.appendingPathComponent(entry))
        }
        return target
    }

    /// A downloaded app carries the browser's quarantine flag on every file
    /// inside, and the copy keeps it. The user's Open Anyway covered the app,
    /// whose signature seals the payload, but each native module the server
    /// later loads (next-swc, node-pty, sharp) would be checked again on its
    /// own and refused with "library load disallowed by system policy".
    private func clearQuarantine(_ root: URL) {
        let attribute = "com.apple.quarantine"
        removexattr(root.path, attribute, XATTR_NOFOLLOW)
        guard let entries = FileManager.default.enumerator(atPath: root.path) else { return }
        while let relative = entries.nextObject() as? String {
            removexattr(root.appendingPathComponent(relative).path, attribute, XATTR_NOFOLLOW)
        }
    }

    private func startServer(runtime: URL) throws {
        let env = serverEnvironment(nodeBin: runtime.appendingPathComponent("node/bin").path)

        let logs = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs").appendingPathComponent(appName)
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        logURL = logs.appendingPathComponent("server.log")
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
        let log = try FileHandle(forWritingTo: logURL)

        let process = Process()
        process.executableURL = runtime.appendingPathComponent("node/bin/node")
        process.arguments = [
            "-r", runtime.appendingPathComponent("exit-with-app.cjs").path,
            runtime.appendingPathComponent("app/node_modules/@agegr/pi-web/bin/pi-web.js").path,
        ]
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = log
        process.standardError = log
        process.terminationHandler = { proc in
            DispatchQueue.main.async { self.serverExited(status: proc.terminationStatus) }
        }
        try process.run()
        server = process
    }

    /// An app opened from Finder gets launchd's bare PATH. pi's bash tool and
    /// the terminals need the one the user's login shell builds (Homebrew,
    /// nvm, ...). The bundled Node comes last, so a Node the user installed
    /// still wins for their own projects.
    private func serverEnvironment(nodeBin: String) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let shellPath = loginShellPath() ?? env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        env["PATH"] = shellPath + ":" + nodeBin
        if env["LANG"] == nil { env["LANG"] = "en_US.UTF-8" }
        return env
    }

    private func loginShellPath() -> String? {
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        let marker = "__PI_WEB_PATH__"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: shell)
        process.arguments = ["-l", "-c", "printf '\(marker)%s\(marker)' \"$PATH\""]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        do { try process.run() } catch { return nil }
        // A shell profile that waits for input must not hold the app up.
        let deadline = DispatchTime.now() + 5
        DispatchQueue.global().asyncAfter(deadline: deadline) { if process.isRunning { process.terminate() } }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard let text = String(data: data, encoding: .utf8) else { return nil }
        let parts = text.components(separatedBy: marker)
        guard parts.count >= 3, !parts[1].isEmpty else { return nil }
        return parts[1]
    }

    private func serverExited(status: Int32) {
        server = nil
        if quitting {
            NSApp.reply(toApplicationShouldTerminate: true)
            return
        }
        fail(L("error.serverStopped", String(status)), showLog: true)
    }

    // MARK: Quit

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let server, server.isRunning else { return .terminateNow }
        quitting = true
        // pi-web.js forwards SIGTERM to Next.js and force-kills it after 5 s.
        server.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            if server.isRunning { kill(server.processIdentifier, SIGKILL) }
        }
        return .terminateLater
    }

    // MARK: Reopen and menus

    /// Opening the app again (Finder, Launchpad, Spotlight) while it runs
    /// opens the page: the way back when the menu bar hides the icon.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openInBrowser()
        return false
    }

    @objc private func openInBrowser() {
        if server?.isRunning == true { NSWorkspace.shared.open(serverURL) }
    }

    @objc private func showLog() {
        if let logURL { NSWorkspace.shared.activateFileViewerSelecting([logURL]) }
    }

    private func buildStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = Self.statusImage()
        item.button?.toolTip = appName
        let menu = NSMenu()
        menu.addItem(withTitle: L("menu.open"), action: #selector(openInBrowser), keyEquivalent: "")
        menu.addItem(withTitle: L("menu.showLog"), action: #selector(showLog), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: L("menu.quit"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        for entry in menu.items where entry.action != #selector(NSApplication.terminate(_:)) { entry.target = self }
        item.menu = menu
        statusItem = item
    }

    /// The π of the app icon, as a template image the menu bar tints.
    private static func statusImage() -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: false) { rect in
            let text = NSAttributedString(string: "π", attributes: [
                .font: NSFont.systemFont(ofSize: 17, weight: .semibold),
                .foregroundColor: NSColor.black,
            ])
            let bounds = text.size()
            text.draw(at: NSPoint(x: (rect.width - bounds.width) / 2, y: (rect.height - bounds.height) / 2))
            return true
        }
        image.isTemplate = true
        return image
    }

    private func fail(_ message: String, showLog: Bool = false) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = L("error.title")
        var detail = message
        if showLog, let tail = logTail() { detail += "\n\n" + tail }
        alert.informativeText = detail
        alert.addButton(withTitle: L("button.quit"))
        if showLog { alert.addButton(withTitle: L("error.showLog")) }
        if alert.runModal() == .alertSecondButtonReturn { self.showLog() }
        quitting = true
        NSApp.terminate(nil)
    }

    private func logTail() -> String? {
        guard let logURL, let text = try? String(contentsOf: logURL, encoding: .utf8) else { return nil }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).suffix(8)
        return lines.joined(separator: "\n")
    }
}

struct LaunchError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
