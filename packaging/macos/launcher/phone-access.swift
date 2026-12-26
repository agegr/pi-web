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
    private var setupURL: URL?
    /// The page was asked for before it had an address.
    private var opensWhenReady = false

    var isRunning: Bool { process != nil }

    func start(runtime: URL, port: String, logs: URL) {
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
        env["PI_WEB_PHONE_NETWORK"] = RemoteAccess.folder.appendingPathComponent("phone-access.json").path
        env["PI_WEB_PHONE_LOG"] = logs.appendingPathComponent("phone-access.log").path
        env["PI_WEB_PHONE_STRINGS"] = strings
        started.environment = env
        let out = Pipe()
        started.standardInput = FileHandle.nullDevice
        started.standardOutput = out
        started.standardError = FileHandle.nullDevice
        started.terminationHandler = { [weak self] ended in
            DispatchQueue.main.async {
                guard let self, self.process === ended else { return }
                self.process = nil
                self.setupURL = nil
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
        }
    }

    /// It ends easytier-core before itself, within seconds.
    func stop() {
        process?.terminate()
        process = nil
        setupURL = nil
        opensWhenReady = false
    }

    func openSetup() {
        opensWhenReady = setupURL == nil
        if let setupURL { NSWorkspace.shared.open(setupURL) }
    }
}
