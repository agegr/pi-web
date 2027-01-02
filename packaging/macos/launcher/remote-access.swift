// Access from other devices: the π menu's switch starts the server with
// `--hostname 0.0.0.0`, as `pi-web` can be started. Never without the
// password, which is pi-web's own (password.swift).

import Foundation

enum RemoteAccess {
    /// Short enough to type on a phone; pi-web throttles wrong passwords
    /// (lib/auth-throttle.ts), which is what keeps guessing slow.
    static let minimumLength = 8
    private static let enabledKey = "remoteAccess"

    static var enabled: Bool {
        get { defaults.bool(forKey: enabledKey) }
        set { defaults.set(newValue, forKey: enabledKey) }
    }

    /// Where the server listens. A switch left on beside a password that is
    /// gone since (removed in Settings, say) turns off rather than open the
    /// server to the network without one.
    static func hostname(_ piWeb: PiWeb) -> String {
        guard enabled else { return "127.0.0.1" }
        if piWeb.hasPassword { return "0.0.0.0" }
        enabled = false
        return "127.0.0.1"
    }

    static var folder: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(appName)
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
