// Pi Web.app: a menu bar shell around the pi-web launcher (bin/pi-web.js).
// It has no Dock icon (LSUIElement): the page, in a browser tab or as an
// installed PWA, is the one window people use, so it is the one icon.
//
// The bundle carries a payload (Node.js + the installed npm package). It is
// copied once per payload id into ~/Library/Caches and run from there: the
// server writes into its own .next (bin/rotate-preview-secrets.js), which must
// never happen inside the signed bundle, and a translocated or read-only
// bundle could not take the write at all. Caches, because the copy can always
// be made again from the bundle: Time Machine skips it, cleaners know it, and
// deleting the app leaves only a cache behind.

import AppKit

let appName = "Pi Web"
let defaultPort = "30141"
let releasesURL = URL(string: "https://github.com/agegr/pi-web/releases")!

/// Text in the user's macOS language, from the bundle's <lang>.lproj/Localizable.strings
/// (the languages of Pi Web's own interface). The app name is never translated.
func L(_ key: String, _ args: String...) -> String {
    let format = NSLocalizedString(key, comment: "")
    return args.isEmpty ? format : String(format: format, arguments: args)
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSMenuItemValidation {
    private var server: Process?
    private var runtimeURL: URL?
    /// Whether the running server listens on the network: the π menu shows
    /// this, not the stored switch, so the user can always turn off what runs.
    private var serverRemote = false
    private var afterStop: (() -> Void)?
    private var statusItem: NSStatusItem?
    /// Check for Updates, or once one is found, Update to <version>.
    private var updateItem: NSMenuItem?
    private var checking = false
    /// From Update to the new app's start: one update at a time, and no
    /// server restart from the π menu in between.
    private var updating = false
    private var remoteItem: NSMenuItem?
    private var portItem: NSMenuItem?
    private var loginItem: NSMenuItem?
    /// Opened by macOS at login: the first server start opens no page.
    private var openedAtLogin = false
    private static let remoteDetailTag = 7
    private let updater = Updater()
    private var quitting = false
    private var port = defaultPort
    private var logURL: URL!
    /// A piweb://open event that arrived during launch, before didFinishLaunching.
    private var launchOpenURL = false
    private var didFinishLaunching = false
    /// A piweb://open event that arrived while the server was still starting.
    private var openWhenReady = false

    private var serverURL: URL { URL(string: "http://127.0.0.1:\(port)")! }

    override init() {
        super.init()
        // Registered before app.run() so a cold launch from a bookmark is caught
        // before applicationDidFinishLaunching would start the normal flow.
        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(handleGetURL(_:withReplyEvent:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )
    }

    /// Only `piweb://open`: opens the page, starts nothing from URL text, takes no parameters.
    static func isOpenURL(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        return parts.scheme?.lowercased() == "piweb"
            && parts.host?.lowercased() == "open"
            && (parts.path.isEmpty || parts.path == "/")
            && parts.query == nil
            && parts.fragment == nil
            && parts.user == nil
            && parts.password == nil
            && parts.port == nil
    }

    @objc private func handleGetURL(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        guard let text = event.paramDescriptor(forKeyword: keyDirectObject)?.stringValue,
              let url = URL(string: text), Self.isOpenURL(url)
        else { return }
        if !didFinishLaunching {
            launchOpenURL = true
            return
        }
        if server?.isRunning == true || Port.isInUse(port) {
            NSWorkspace.shared.open(serverURL)
        } else {
            // Still starting (the runtime copy can take a while): open the page
            // once the server is up, as a cold launch from the bookmark does.
            openWhenReady = true
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        didFinishLaunching = true
        openedAtLogin = LoginItem.openedApp
        LoginItem.restoreAfterUpdate()
        port = Port.initial
        if launchOpenURL {
            // Opened from a bookmark (piweb://open). Something already answers on
            // the port (e.g. `pi-web` from npm): just open it and step back, with
            // no port-in-use alert and no server of our own left in the menu bar.
            if Port.isInUse(port) {
                NSWorkspace.shared.open(serverURL)
                quitting = true
                NSApp.terminate(nil)
                return
            }
            startApp(opensPage: true)
            return
        }
        while Port.isInUse(port) {
            guard let other = portInUse() else { return }
            Port.stored = other
            port = other
        }
        startApp(opensPage: false)
    }

    private func startApp(opensPage: Bool) {
        buildStatusItem()
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let runtime = try self.prepareRuntime()
                DispatchQueue.main.async {
                    do { try self.startServer(runtime: runtime, opensPage: opensPage) } catch { self.fail(error.localizedDescription) }
                }
            } catch {
                DispatchQueue.main.async { self.fail(error.localizedDescription) }
            }
        }
    }

    // MARK: Port

    /// Something already answers on the port: most often a Pi Web that is
    /// running already (this app, or `pi-web` from npm), so offer to open it.
    /// Returns the port to use instead, or nil when the app quits.
    private func portInUse() -> String? {
        while true {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = L("port.inUse.title", port)
            alert.informativeText = L("port.inUse.detail")
            alert.addButton(withTitle: L("port.inUse.open"))
            alert.addButton(withTitle: L("port.inUse.other"))
            alert.addButton(withTitle: L("button.quit"))
            let choice = alert.runModal()
            if choice == .alertSecondButtonReturn {
                if let other = askPort(L("port.otherTitle"), L("port.otherDetail"), L("button.ok"), Port.suggestion(after: port)) {
                    return other
                }
                continue
            }
            if choice == .alertFirstButtonReturn { NSWorkspace.shared.open(serverURL) }
            quitting = true
            NSApp.terminate(nil)
            return nil
        }
    }

    @objc private func changePort() {
        guard let chosen = askPort(L("port.title"), L("port.detail"), L("remote.changeButton"), port), chosen != port else { return }
        Port.stored = chosen
        port = chosen
        restartServer(opensPage: true)
    }

    /// A port the server can take, or the current one unchanged.
    private func askPort(_ title: String, _ detail: String, _ button: String, _ initial: String) -> String? {
        var text = initial
        var problem: String?
        while true {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = title
            alert.informativeText = problem.map { detail + "\n\n" + $0 } ?? detail
            let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
            field.stringValue = text
            alert.accessoryView = field
            alert.addButton(withTitle: button)
            alert.addButton(withTitle: L("button.cancel"))
            alert.window.initialFirstResponder = field
            guard alert.runModal() == .alertFirstButtonReturn else { return nil }
            text = field.stringValue.trimmingCharacters(in: .whitespaces)
            guard let number = Int(text), Port.range.contains(number) else {
                problem = L("port.invalid")
                continue
            }
            if (String(number) == port && server != nil) || Port.isAvailable(number) { return String(number) }
            problem = L("port.unavailable", String(number))
        }
    }

    // MARK: Runtime

    private func prepareRuntime() throws -> URL {
        let fm = FileManager.default
        guard let payload = Bundle.main.resourceURL?.appendingPathComponent("payload"),
              let id = try? String(contentsOf: payload.appendingPathComponent("payload-id"), encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines),
              !id.isEmpty
        else { throw LaunchError(L("error.payloadMissing")) }

        let support = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent(appName).appendingPathComponent("runtime")
        // Earlier builds kept it in Application Support, which Time Machine backs up.
        if let old = try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
            .appendingPathComponent(appName).appendingPathComponent("runtime") {
            try? fm.removeItem(at: old)
        }
        let target = support.appendingPathComponent(id)
        let marker = target.appendingPathComponent(".complete")
        // A cleaner may have emptied the cache in part: the copy is whole only
        // with its marker and what the server starts from.
        let needed = ["exit-with-app.cjs", "app/node_modules/@agegr/pi-web/bin/pi-web.js",
                      "app/node_modules/@agegr/pi-web/.next/BUILD_ID"]
        if fm.fileExists(atPath: marker.path),
           fm.isExecutableFile(atPath: target.appendingPathComponent("node/bin/node").path),
           needed.allSatisfy({ fm.fileExists(atPath: target.appendingPathComponent($0).path) }) {
            return target
        }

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
    /// later loads (node-pty) would be checked again on its
    /// own and refused with "library load disallowed by system policy".
    private func clearQuarantine(_ root: URL) {
        let attribute = "com.apple.quarantine"
        removexattr(root.path, attribute, XATTR_NOFOLLOW)
        guard let entries = FileManager.default.enumerator(atPath: root.path) else { return }
        while let relative = entries.nextObject() as? String {
            removexattr(root.appendingPathComponent(relative).path, attribute, XATTR_NOFOLLOW)
        }
    }

    /// `opensPage`: at a new address the open pages are gone, so pi-web.js opens
    /// one even in an app that an update started with PI_WEB_NO_OPEN (relaunch).
    private func startServer(runtime: URL, opensPage: Bool = false) throws {
        let env = serverEnvironment(runtime: runtime)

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
            // The page this app opens, and the port check before it, use this
            // one, whatever PORT the user's shell sets.
            "--port", port,
        ]
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        var serverEnv = env
        serverEnv["PI_WEB_APP_PID"] = String(getpid())  // read by exit-with-app.cjs
        let openPage = opensPage || openWhenReady
        openWhenReady = false
        if openPage { serverEnv.removeValue(forKey: "PI_WEB_NO_OPEN") }
        if runtimeURL == nil && openedAtLogin && !openPage { serverEnv["PI_WEB_NO_OPEN"] = "1" }
        process.environment = serverEnv
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = log
        process.standardError = log
        process.terminationHandler = { proc in
            DispatchQueue.main.async { self.serverExited(status: proc.terminationStatus) }
        }
        try process.run()
        server = process
        serverRemote = env["PI_WEB_HOSTNAME"] == "0.0.0.0"
        if RemoteAccess.enabled && !serverRemote {
            DispatchQueue.main.async { self.notice(L("remote.unavailableTitle"), L("remote.unavailableDetail")) }
        }
        if runtimeURL == nil {
            updater.onAvailable = { [weak self] update in self?.updateAvailable(update) }
            // At login the network may not be up yet, and a failed check
            // waits a day for the next one.
            updater.start(after: openedAtLogin ? 5 * 60 : 0)
        }
        runtimeURL = runtime
    }

    /// An app opened from Finder gets launchd's bare environment. pi's bash
    /// tool and the terminals need the one a shell in Terminal has: the PATH
    /// and variables (API keys, Homebrew, nvm, conda, ...) the user's profile
    /// and rc files set, as with `pi-web` run from a terminal. The bundled
    /// Node comes last in PATH, so a Node the user installed still wins for
    /// their own projects.
    private func serverEnvironment(runtime: URL) -> [String: String] {
        let node = runtime.appendingPathComponent("node/bin/node")
        var env = ProcessInfo.processInfo.environment
        if let shellEnv = userShellEnvironment(node: node) {
            env.merge(shellEnv) { _, shell in shell }
        }
        env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin") + ":" + node.deletingLastPathComponent().path
        if env["LANG"] == nil { env["LANG"] = "en_US.UTF-8" }
        // The π menu's switch alone decides where the server listens: a
        // PI_WEB_HOSTNAME or PI_WEB_PASSWORD this app inherited (launchctl
        // setenv, open --env) must not expose it while the switch is off.
        // Nor does it listen on the network when pi-web cannot replace the
        // preview secret its npm package ships with (bin/rotate-preview-secrets.js):
        // anyone who knows that one gets past the password.
        let next = runtime.appendingPathComponent("app/node_modules/@agegr/pi-web/.next")
        if RemoteAccess.enabled, let password = RemoteAccess.password, Self.canWrite(next) {
            env["PI_WEB_HOSTNAME"] = "0.0.0.0"
            env["PI_WEB_PASSWORD"] = password
        } else {
            env["PI_WEB_HOSTNAME"] = "127.0.0.1"
            env.removeValue(forKey: "PI_WEB_PASSWORD")
        }
        return env
    }

    /// Whether pi-web can rewrite its prerender manifest here, as it does at
    /// each start: a file it may create in the folder, and the manifest open
    /// to writing.
    private static func canWrite(_ folder: URL) -> Bool {
        let fm = FileManager.default
        let manifest = folder.appendingPathComponent("prerender-manifest.json").path
        if fm.fileExists(atPath: manifest) && !fm.isWritableFile(atPath: manifest) { return false }
        let probe = folder.appendingPathComponent(".pi-web-write-\(getpid())")
        guard fm.createFile(atPath: probe.path, contents: nil) else { return false }
        try? fm.removeItem(at: probe)
        return true
    }

    /// The environment of an interactive login shell, as Terminal opens one:
    /// `-l` reads the profile (~/.zprofile), `-i` the rc file (~/.zshrc). The
    /// bundled Node prints it as JSON, so values with newlines survive and
    /// any shell (zsh, bash, fish) can run the command.
    private func userShellEnvironment(node: URL) -> [String: String]? {
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        let marker = "__PI_WEB_ENV__"
        let quotedNode = "'" + node.path.replacingOccurrences(of: "'", with: "'\\''") + "'"
        let script = "process.stdout.write(\"\(marker)\"+JSON.stringify(process.env)+\"\(marker)\")"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: shell)
        process.arguments = ["-i", "-l", "-c", "\(quotedNode) -e '\(script)'"]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice

        // Done at the closing marker, not at end of file: a background job the
        // profile starts can keep the pipe open long after the shell exits.
        // A profile or rc file that waits for input gets 5 seconds, then the
        // app keeps launchd's environment.
        let lock = NSLock()
        var buffer = Data()
        var finished = false
        let done = DispatchSemaphore(value: 0)
        func parsed() -> String? {
            guard let text = String(data: buffer, encoding: .utf8) else { return nil }
            let parts = text.components(separatedBy: marker)
            return parts.count >= 3 && !parts[1].isEmpty ? parts[1] : nil
        }
        out.fileHandleForReading.readabilityHandler = { handle in
            let chunk = handle.availableData
            lock.lock()
            defer { lock.unlock() }
            guard !finished else { return }
            buffer.append(chunk)
            if chunk.isEmpty || parsed() != nil {
                finished = true
                done.signal()
            }
        }
        do { try process.run() } catch {
            out.fileHandleForReading.readabilityHandler = nil
            return nil
        }
        _ = done.wait(timeout: .now() + 5)
        out.fileHandleForReading.readabilityHandler = nil
        if process.isRunning { process.terminate() }
        lock.lock()
        defer { lock.unlock() }
        finished = true
        guard let json = parsed()?.data(using: .utf8),
              var env = (try? JSONSerialization.jsonObject(with: json)) as? [String: String]
        else { return nil }
        // That shell's own bookkeeping, not the user's settings.
        for name in ["PWD", "OLDPWD", "SHLVL", "_"] { env.removeValue(forKey: name) }
        return env
    }

    private func serverExited(status: Int32) {
        server = nil
        if let next = afterStop {
            afterStop = nil
            next()
            return
        }
        fail(L("error.serverStopped", String(status)), showLog: true)
    }

    /// Stops the server, then continues: with a quit, or an update's swap.
    private func stopServer(then next: @escaping () -> Void) {
        guard let server, server.isRunning else { return next() }
        afterStop = next
        // pi-web.js forwards SIGTERM to Next.js and force-kills it after 5 s.
        server.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            if server.isRunning { kill(server.processIdentifier, SIGKILL) }
        }
    }

    // MARK: Quit

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard server?.isRunning == true else { return .terminateNow }
        quitting = true
        stopServer { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    // MARK: Update

    private func updateAvailable(_ update: AvailableUpdate) {
        guard !updating else { return }
        updateItem?.title = L("update.menu", update.version)
        // A red dot on the π, not an alert: nothing interrupts. Clicking the
        // menu item still asks before the restart.
        if UserDefaults.standard.string(forKey: Self.seenUpdateKey) != update.version {
            showUpdateBadge(update)
        }
    }

    @objc private func updateClicked() {
        if let update = updater.available { offerUpdate(update) } else { checkForUpdates() }
    }

    /// The user asked, so this check answers in a dialog whatever it finds.
    private func checkForUpdates() {
        checking = true
        updateItem?.title = L("update.checking")
        Task { @MainActor in
            var failed = false
            do { try await updater.checkNow() } catch { failed = true }
            checking = false
            guard !quitting else { return }
            // The daily check may have found one meanwhile.
            if let update = updater.available {
                updateAvailable(update)
                updateSeen()
                return offerUpdate(update)
            }
            updateItem?.title = L("update.checkMenu")
            if failed {
                notice(L("update.checkFailed"), L("update.tryLater"))
            } else {
                notice(L("update.upToDate", Updater.currentVersion), "")
            }
        }
    }

    @objc private func openReleases() {
        NSWorkspace.shared.open(releasesURL)
    }

    /// The menu enables its items itself (autoenablesItems), so an item's
    /// isEnabled set by hand does not hold: it asks here instead.
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(updateClicked):
            return !updating && !checking
        case #selector(toggleRemoteAccess), #selector(changePassword), #selector(changePort):
            return !updating
        default:
            return true
        }
    }

    private func offerUpdate(_ update: AvailableUpdate) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = L("update.title", update.version)
        alert.informativeText = L("update.detail")
        alert.addButton(withTitle: L("update.install"))
        alert.addButton(withTitle: L("update.later"))
        if alert.runModal() == .alertFirstButtonReturn { install(update) }
    }

    /// Opened where it was downloaded, the app runs from a read-only copy at
    /// a random path, which cannot be replaced.
    private static var isTranslocated: Bool { Bundle.main.bundleURL.path.contains("/AppTranslocation/") }

    private func install(_ update: AvailableUpdate) {
        guard !updating else { return }
        let appURL = Bundle.main.bundleURL
        guard !Self.isTranslocated else {
            return notice(L("update.failed"), L("update.moveFirst"))
        }
        updating = true
        updateItem?.title = L("update.downloading")
        Task {
            do {
                let newApp = try await updater.prepare(replacing: appURL)
                await MainActor.run { self.swap(to: newApp, at: appURL) }
            } catch {
                await MainActor.run { self.updateFailed(error, update) }
            }
        }
    }

    /// The only part that stops the server: everything that can fail
    /// without it already passed.
    private func swap(to newApp: URL, at appURL: URL) {
        // Asked of the app that registered, before another takes its place.
        let startsAtLogin = LoginItem.enabled
        stopServer {
            do {
                _ = try FileManager.default.replaceItemAt(appURL, withItemAt: newApp)
            } catch {
                if let runtime = self.runtimeURL { try? self.startServer(runtime: runtime) }
                if let update = self.updater.available { self.updateFailed(error, update) }
                return
            }
            self.relaunch(appURL, startsAtLogin: startsAtLogin)
        }
    }

    /// Starts the new app once this one is gone. It runs the new binary
    /// directly so it keeps this process's environment, and opens no browser
    /// tab: the pages already open reconnect by themselves.
    private func relaunch(_ appURL: URL, startsAtLogin: Bool) {
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath: "/bin/sh")
        helper.arguments = [
            "-c", "while kill -0 \"$0\" 2>/dev/null; do sleep 0.2; done; exec \"$1\"",
            String(getpid()), appURL.appendingPathComponent("Contents/MacOS/PiWeb").path,
        ]
        var env = ProcessInfo.processInfo.environment
        env["PI_WEB_NO_OPEN"] = "1"
        if startsAtLogin { LoginItem.passOn(to: &env) }
        helper.environment = env
        helper.standardInput = FileHandle.nullDevice
        helper.standardOutput = FileHandle.nullDevice
        helper.standardError = FileHandle.nullDevice
        try? helper.run()
        quitting = true
        NSApp.terminate(nil)
    }

    private func updateFailed(_ error: Error, _ update: AvailableUpdate) {
        updating = false
        updateItem?.title = L("update.menu", update.version)
        notice(L("update.failed"), error.localizedDescription)
    }

    private func notice(_ title: String, _ detail: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        alert.addButton(withTitle: L("button.ok"))
        alert.runModal()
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
        remoteItem = menu.addItem(withTitle: L("remote.menu"), action: #selector(toggleRemoteAccess), keyEquivalent: "")
        portItem = menu.addItem(withTitle: "", action: #selector(changePort), keyEquivalent: "")
        loginItem = menu.addItem(withTitle: L("login.menu"), action: #selector(toggleLoginItem), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "\(appName) \(Updater.currentVersion)", action: #selector(openReleases), keyEquivalent: "")
        updateItem = menu.addItem(withTitle: L("update.checkMenu"), action: #selector(updateClicked), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: L("menu.quit"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        for entry in menu.items where entry.action != #selector(NSApplication.terminate(_:)) { entry.target = self }
        menu.delegate = self
        item.menu = menu
        statusItem = item
    }

    /// The remote access lines follow the switch and the current network:
    /// rebuilt each time the menu opens.
    func menuNeedsUpdate(_ menu: NSMenu) {
        portItem?.title = L("port.menu", port)
        loginItem?.state = LoginItem.enabled ? .on : .off
        guard let remoteItem else { return }
        for item in menu.items where item.tag == Self.remoteDetailTag { menu.removeItem(item) }
        remoteItem.state = serverRemote ? .on : .off
        guard serverRemote else { return }
        var index = menu.index(of: remoteItem)
        for address in RemoteAccess.addresses() {
            let url = "http://\(address):\(port)"
            let item = NSMenuItem(title: L("remote.copy", url), action: #selector(copyAddress(_:)), keyEquivalent: "")
            item.representedObject = url
            index += 1
            menu.insertItem(item, at: index)
        }
        index += 1
        menu.insertItem(NSMenuItem(title: L("remote.changeMenu"), action: #selector(changePassword), keyEquivalent: ""), at: index)
        for item in menu.items[(menu.index(of: remoteItem) + 1)...index] {
            item.tag = Self.remoteDetailTag
            item.target = self
        }
    }

    // MARK: Start at login

    @objc private func toggleLoginItem() {
        do {
            if LoginItem.enabled { return try LoginItem.disable() }
            // macOS would register the translocated copy, gone at the next login.
            guard !Self.isTranslocated else { return notice(L("login.failed"), L("login.moveFirst")) }
            try LoginItem.enable()
        } catch {
            notice(L("login.failed"), error.localizedDescription)
        }
    }

    // MARK: Remote access

    @objc private func copyAddress(_ sender: NSMenuItem) {
        guard let url = sender.representedObject as? String else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
    }

    @objc private func toggleRemoteAccess() {
        if serverRemote {
            RemoteAccess.enabled = false
            return restartServer()
        }
        if RemoteAccess.password == nil {
            guard let password = askPassword(L("remote.title"), L("remote.detail"), L("remote.turnOn")) else { return }
            do { try RemoteAccess.setPassword(password) } catch { return notice(L("error.title"), error.localizedDescription) }
        } else {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = L("remote.title")
            alert.informativeText = L("remote.detail")
            alert.addButton(withTitle: L("remote.turnOn"))
            alert.addButton(withTitle: L("button.cancel"))
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        RemoteAccess.enabled = true
        restartServer()
    }

    @objc private func changePassword() {
        guard let password = askPassword(L("remote.changeTitle"), L("remote.changeDetail"), L("remote.changeButton")) else { return }
        do { try RemoteAccess.setPassword(password) } catch { return notice(L("error.title"), error.localizedDescription) }
        restartServer()
    }

    /// A password typed twice, at least RemoteAccess.minimumLength long.
    private func askPassword(_ title: String, _ detail: String, _ button: String) -> String? {
        var problem: String?
        while true {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = title
            alert.informativeText = problem.map { detail + "\n\n" + $0 } ?? detail
            let first = NSSecureTextField(frame: NSRect(x: 0, y: 30, width: 260, height: 24))
            first.placeholderString = L("remote.password", String(RemoteAccess.minimumLength))
            let second = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
            second.placeholderString = L("remote.repeat")
            first.nextKeyView = second
            let fields = NSView(frame: NSRect(x: 0, y: 0, width: 260, height: 54))
            fields.addSubview(first)
            fields.addSubview(second)
            alert.accessoryView = fields
            alert.addButton(withTitle: button)
            alert.addButton(withTitle: L("button.cancel"))
            alert.window.initialFirstResponder = first
            guard alert.runModal() == .alertFirstButtonReturn else { return nil }
            let password = first.stringValue
            if password.count < RemoteAccess.minimumLength {
                problem = L("remote.tooShort", String(RemoteAccess.minimumLength))
            } else if password != second.stringValue {
                problem = L("remote.mismatch")
            } else {
                return password
            }
        }
    }

    /// The new address and password take effect only in a new server.
    private func restartServer(opensPage: Bool = false) {
        guard let runtime = runtimeURL else { return }
        stopServer {
            do { try self.startServer(runtime: runtime, opensPage: opensPage) } catch { self.fail(error.localizedDescription) }
        }
    }

    /// The π of the app icon. Plain, a template image the menu bar tints. With
    /// a red dot (an update): not a template, which could hold no red, so the
    /// π takes the menu bar's text color, resolved at each draw, light or dark.
    private static func statusImage(badge: Bool = false) -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: false) { rect in
            let text = NSAttributedString(string: "π", attributes: [
                .font: NSFont.systemFont(ofSize: 17, weight: .semibold),
                .foregroundColor: badge ? NSColor.labelColor : NSColor.black,
            ])
            let bounds = text.size()
            text.draw(at: NSPoint(x: (rect.width - bounds.width) / 2, y: (rect.height - bounds.height) / 2))
            if badge {
                NSColor.systemRed.setFill()
                NSBezierPath(ovalIn: NSRect(x: rect.width - 7, y: rect.height - 7, width: 6, height: 6)).fill()
            }
            return true
        }
        image.isTemplate = !badge
        return image
    }

    private static let seenUpdateKey = "seenUpdateVersion"

    /// The update's red dot and tooltip, or the plain π.
    private func showUpdateBadge(_ update: AvailableUpdate?) {
        statusItem?.button?.image = Self.statusImage(badge: update != nil)
        statusItem?.button?.toolTip = update.map { L("update.title", $0.version) } ?? appName
    }

    /// Opening the menu is seeing the update: the dot goes, for this version
    /// for good; the menu item stays.
    func menuWillOpen(_ menu: NSMenu) {
        updateSeen()
    }

    private func updateSeen() {
        guard let update = updater.available,
              UserDefaults.standard.string(forKey: Self.seenUpdateKey) != update.version else { return }
        UserDefaults.standard.set(update.version, forKey: Self.seenUpdateKey)
        showUpdateBadge(nil)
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
