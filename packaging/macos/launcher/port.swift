// The port the server listens on: the one chosen in the π menu, else PORT
// from the app's environment, else 30141.

import Foundation

enum Port {
    private static let key = "port"
    /// Below 1024 the server would need root on 127.0.0.1.
    static let range = 1024...65535
    /// The Fetch standard's bad ports: browsers do not open them, and Next.js
    /// refuses to start on most (its get-reserved-port.js).
    private static let reserved: Set<Int> = [
        1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
    ]

    static var stored: String? {
        get {
            let number = UserDefaults.standard.integer(forKey: key)
            return range.contains(number) && !reserved.contains(number) ? String(number) : nil
        }
        set { UserDefaults.standard.set(newValue.flatMap { Int($0) }, forKey: key) }
    }

    static var initial: String {
        stored ?? ProcessInfo.processInfo.environment["PORT"] ?? defaultPort
    }

    /// Whether something answers on the port already.
    static func isInUse(_ port: String) -> Bool {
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

    static func isAvailable(_ number: Int) -> Bool {
        range.contains(number) && !reserved.contains(number) && !isInUse(String(number))
    }

    /// The next port up that the server could take, to suggest.
    static func suggestion(after port: String) -> String {
        let start = (Int(port) ?? 30141) + 1
        return (start..<(start + 20)).first(where: isAvailable).map(String.init) ?? ""
    }
}
