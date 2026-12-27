// Phone access: the π menu's switch runs EasyTier next to the server, which
// carries a phone's connection to Pi Web's port on 127.0.0.1 from any
// network. packaging/phone-access does the work, for the Windows app too; this
// starts and stops it, and opens the page it serves to set a phone up.
//
// Like access from other devices, never without the password: a phone's
// request reaches the server from 127.0.0.1, as one from this Mac does.

import AppKit

final class PhoneAccess {
    private static let enabledKey = "phoneAccess"

    static var enabled: Bool {
        get { UserDefaults.standard.bool(forKey: enabledKey) && RemoteAccess.password != nil }
        set { UserDefaults.standard.set(newValue, forKey: enabledKey) }
    }

    private var process: Process?
    /// Told to stop, and not seen to end yet.
    private var ending: Process?
    private var setupURL: URL?
    /// The page was asked for before it had an address.
    private var opensWhenReady = false

    /// Why it ended, for a user who waits for the page.
    var onFailure: (String) -> Void = { _ in }

    var isRunning: Bool { process != nil }

    /// `asked`: the user waits for the page.
    func start(runtime: URL, port: String, logs: URL, asked: Bool = false) {
        stop()
        guard let strings = Bundle.main.path(forResource: "Localizable", ofType: "strings") else { return }
        let started = Process()
        started.executableURL = runtime.appendingPathComponent("node/bin/node")
        started.arguments = [
            "-r", runtime.appendingPathComponent("exit-with-app.cjs").path,
            runtime.appendingPathComponent("phone-access/main.mjs").path,
        ]
        var env = ProcessInfo.processInfo.environment
        env["PI_WEB_APP_PID"] = String(getpid())  // read by exit-with-app.cjs
        env["PI_WEB_PHONE_PORT"] = port
        env["PI_WEB_PHONE_PASSWORD"] = RemoteAccess.password
        env["PI_WEB_PHONE_NETWORK"] = RemoteAccess.folder.appendingPathComponent("phone-access.json").path
        env["PI_WEB_PHONE_LOG"] = logs.appendingPathComponent("phone-access.log").path
        env["PI_WEB_PHONE_STRINGS"] = strings
        started.environment = env
        let out = Pipe()
        started.standardInput = FileHandle.nullDevice
        started.standardOutput = out
        let errors = Pipe()
        started.standardError = errors
        started.terminationHandler = { [weak self] ended in
            let reason = String(decoding: errors.fileHandleForReading.readDataToEndOfFile().suffix(1_000), as: UTF8.self)
            DispatchQueue.main.async {
                guard let self, self.process === ended else { return }
                let awaited = self.opensWhenReady
                self.process = nil
                self.setupURL = nil
                self.opensWhenReady = false
                self.sweep()  // It did not end easytier-core if it was killed.
                if awaited { self.onFailure(reason.trimmingCharacters(in: .whitespacesAndNewlines)) }
            }
        }
        // Its one line: "setup <url>".
        var buffer = Data()
        out.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            buffer.append(chunk)
            guard chunk.isEmpty || buffer.contains(0x0A) else { return }
            handle.readabilityHandler = nil
            let parts = String(decoding: buffer, as: UTF8.self).split(whereSeparator: \.isWhitespace)
            guard parts.count >= 2, parts[0] == "setup", let url = URL(string: String(parts[1])) else { return }
            DispatchQueue.main.async {
                guard let self, self.process === started else { return }
                self.setupURL = url
                if self.opensWhenReady { self.openSetup() }
            }
        }
        do {
            try started.run()
            process = started
        } catch {
            out.fileHandleForReading.readabilityHandler = nil
            if asked { onFailure(error.localizedDescription) }
        }
    }

    /// It ends easytier-core before itself, most often at once; sweep() makes
    /// sure.
    func stop() {
        process?.terminate()
        if process != nil { ending = process }
        process = nil
        setupURL = nil
        opensWhenReady = false
    }

    /// Leaves no easytier-core of this app running, whatever became of the
    /// process that started it: found by its path, so one that an earlier run
    /// of the app left behind goes too.
    func sweep() {
        if let ending, ending.isRunning { kill(ending.processIdentifier, SIGKILL) }
        ending = nil
        for _ in 0..<100 {
            let left = Self.cores()
            if left.isEmpty { return }
            left.forEach { kill($0, SIGKILL) }
            usleep(20_000)
        }
    }

    /// Each version's runtime folder has its own (AppDelegate.prepareRuntime).
    static func cores() -> [pid_t] {
        let runtimes = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(appName).appendingPathComponent("runtime").path
        // The kernel names files by their real path.
        let root = (realpath(runtimes, nil).map { pointer -> String in
            defer { free(pointer) }
            return String(cString: pointer)
        } ?? runtimes) + "/"
        var pids = [pid_t](repeating: 0, count: Int(proc_listallpids(nil, 0)) + 64)
        let count = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
        return pids.prefix(Int(max(count, 0))).filter { pid in
            var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
            guard pid > 0, proc_pidpath(pid, &path, UInt32(path.count)) > 0 else { return false }
            let name = String(cString: path)
            return name.hasPrefix(root) && name.hasSuffix("/easytier/easytier-core")
        }
    }

    func openSetup() {
        opensWhenReady = setupURL == nil
        if let setupURL { NSWorkspace.shared.open(setupURL) }
    }
}
