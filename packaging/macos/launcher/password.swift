// The password is pi-web's: `pi-web set-password` keeps it in pi's agent
// folder, where Settings changes it too, and a running server takes a new one
// at once. The π menu runs it with the environment the server gets, so both
// find the same folder (PI_CODING_AGENT_DIR may come from the shell profile).

import Foundation

struct PiWeb {
    let node: URL
    let script: URL
    let environment: [String: String]

    /// Throws pi-web's reason.
    func setPassword(_ password: String) throws {
        let (status, errors) = try run(["set-password"], input: password)
        guard status == 0 else { throw LaunchError(errors) }
    }

    var hasPassword: Bool { (try? run(["set-password", "--check"]))?.status == 0 }

    fileprivate func run(_ arguments: [String], input: String = "") throws -> (status: Int32, errors: String) {
        let process = Process()
        process.executableURL = node
        process.arguments = [script.path] + arguments
        process.environment = environment
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        // In the pipe before it starts: a write to one it has closed would end this app.
        let stdin = Pipe()
        try stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8))
        try stdin.fileHandleForWriting.close()
        process.standardInput = stdin
        process.standardOutput = FileHandle.nullDevice
        let stderr = Pipe()
        process.standardError = stderr
        try process.run()
        let errors = String(decoding: stderr.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        return (process.terminationStatus, errors.trimmingCharacters(in: .whitespacesAndNewlines))
    }
}

/// Before pi-web had them, this app kept the password and the phone network in
/// its own folder, and the phone switch in UserDefaults.
/// packaging/move-old-settings.cjs copies them to pi's agent folder, once.
enum OldSettings {
    private static let movedKey = "movedToPiWeb"

    /// A failure is tried again at the next start.
    static func move(to piWeb: PiWeb, with script: URL) {
        guard !defaults.bool(forKey: movedKey) else { return }
        let old = RemoteAccess.folder
        let password = (try? String(contentsOf: old.appendingPathComponent("remote-access-password"), encoding: .utf8)) ?? ""
        do {
            let (status, errors) = try PiWeb(node: piWeb.node, script: script, environment: piWeb.environment).run(
                [piWeb.script.path, old.appendingPathComponent("phone-access.json").path, defaults.bool(forKey: "phoneAccess") ? "on" : "off"],
                input: password)
            guard status == 0 else { throw LaunchError(errors) }
            defaults.set(true, forKey: movedKey)
        } catch {
            NSLog("Pi Web: the old settings did not move: %@", error.localizedDescription)
        }
    }
}
