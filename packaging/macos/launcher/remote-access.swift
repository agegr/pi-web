// Access from other devices: the π menu's switch binds the server to every
// interface (PI_WEB_HOSTNAME=0.0.0.0) behind a password the user sets
// (PI_WEB_PASSWORD). Never one without the other.
//
// The password lives in a file only the user can read, as pi keeps its API
// keys in ~/.pi/agent/auth.json. Not in the Keychain: the app is ad-hoc
// signed, every update changes its signature, and the Keychain would then
// ask for the Mac's login password before handing the item to the new app.

import Foundation

enum RemoteAccess {
    /// Short enough to type on a phone; pi-web throttles wrong passwords
    /// (lib/auth-throttle.ts), which is what keeps guessing slow.
    static let minimumLength = 8
    private static let enabledKey = "remoteAccess"

    static var enabled: Bool {
        get { UserDefaults.standard.bool(forKey: enabledKey) && password != nil }
        set { UserDefaults.standard.set(newValue, forKey: enabledKey) }
    }

    static var folder: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(appName)
    }

    private static var passwordURL: URL { folder.appendingPathComponent("remote-access-password") }

    static var password: String? {
        guard let text = try? String(contentsOf: passwordURL, encoding: .utf8), !text.isEmpty else { return nil }
        return text
    }

    /// The password that turns access on when there is none. It starts with
    /// both switches off: one stored next to a password that is gone since
    /// (deleted with its folder, say) must not come back on with this one.
    static func setFirstPassword(_ password: String) throws {
        enabled = false
        PhoneAccess.enabled = false
        try setPassword(password)
    }

    static func setPassword(_ password: String) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: passwordURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        // The file is 0600 before the password is in it.
        let temp = passwordURL.appendingPathExtension("tmp")
        try? fm.removeItem(at: temp)
        guard fm.createFile(atPath: temp.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        try Data(password.utf8).write(to: temp)
        guard rename(temp.path, passwordURL.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
    }

    /// The IPv4 addresses other devices can reach, as pi-web prints them
    /// under "Reachable at" (bin/network-addresses.js).
    static func addresses() -> [String] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return [] }
        defer { freeifaddrs(list) }
        var found: [String] = []
        for entry in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let flags = Int32(entry.pointee.ifa_flags)
            guard let address = entry.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET),
                  flags & IFF_UP != 0, flags & IFF_RUNNING != 0, flags & IFF_LOOPBACK == 0
            else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count),
                           nil, 0, NI_NUMERICHOST) == 0 {
                let text = String(cString: host)
                if !found.contains(text) { found.append(text) }
            }
        }
        return found
    }
}
