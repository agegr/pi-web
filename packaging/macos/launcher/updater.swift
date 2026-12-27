// Updates Pi Web.app from the repository's GitHub Releases.
//
// The app checks the latest published release (a draft is not one, so a
// release ships to the app only when the maintainer publishes it) and finds
// its own zip by name: Pi-Web-macos-<arch>.zip. The download is checked
// against the asset's sha256 digest from GitHub, unpacked next to the
// installed app, and checked again (signature intact, same bundle id, the
// version it claims) before anything stops.
//
// URLSession does not quarantine what this app downloads, so the new copy
// opens without Gatekeeper's Open Anyway: only the first download from a
// browser needs it.

import AppKit
import CryptoKit

#if arch(arm64)
let appArch = "arm64"
#else
let appArch = "x64"
#endif

struct AvailableUpdate {
    let version: String
    let url: URL
    let sha256: String
}

final class Updater {
    /// Set PI_WEB_UPDATE_URL to try an update against a local copy of the feed.
    private let feed = URL(string: ProcessInfo.processInfo.environment["PI_WEB_UPDATE_URL"]
        ?? "https://api.github.com/repos/agegr/pi-web/releases/latest")!
    private var timer: Timer?
    private(set) var available: AvailableUpdate?
    var onAvailable: ((AvailableUpdate) -> Void)?

    static var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    func start(after delay: TimeInterval) {
        let timer = Timer(fire: Date(timeIntervalSinceNow: delay), interval: 24 * 60 * 60, repeats: true) { [weak self] _ in self?.check() }
        RunLoop.main.add(timer, forMode: .default)
        self.timer = timer
    }

    private struct Release: Decodable {
        struct Asset: Decodable {
            let name: String
            let browser_download_url: URL
            let digest: String?
        }
        let tag_name: String
        let assets: [Asset]
    }

    /// Soon after the start and once a day, in silence: a failure waits for the next one.
    private func check() {
        Task {
            guard let found = try? await latest() else { return }
            await MainActor.run {
                guard self.available?.version != found.version else { return }
                self.available = found
                self.onAvailable?(found)
            }
        }
    }

    /// The menu's check: `available` holds what it found, and an error says
    /// that it could not tell.
    @MainActor func checkNow() async throws {
        if let found = try await latest() { available = found }
    }

    /// The latest published release, or nil when it is not newer than this
    /// app. A newer one without this app's zip throws: "up to date" would be
    /// wrong.
    private func latest() async throws -> AvailableUpdate? {
        var request = URLRequest(url: feed)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw LaunchError(L("update.tryLater")) }
        let release = try JSONDecoder().decode(Release.self, from: data)
        let version = release.tag_name.hasPrefix("v") ? String(release.tag_name.dropFirst()) : release.tag_name
        guard Self.isNewer(version, than: Self.currentVersion) else { return nil }
        guard let asset = release.assets.first(where: { $0.name == "Pi-Web-macos-\(appArch).zip" }),
              let digest = asset.digest, digest.hasPrefix("sha256:")
        else { throw LaunchError(L("update.tryLater")) }
        return AvailableUpdate(version: version, url: asset.browser_download_url, sha256: String(digest.dropFirst(7)))
    }

    static func isNewer(_ candidate: String, than current: String) -> Bool {
        let a = candidate.split(separator: ".").map { Int($0) ?? 0 }
        let b = current.split(separator: ".").map { Int($0) ?? 0 }
        for index in 0..<max(a.count, b.count) {
            let x = index < a.count ? a[index] : 0, y = index < b.count ? b[index] : 0
            if x != y { return x > y }
        }
        return false
    }

    /// Downloads and checks the latest release, and returns the new app
    /// unpacked on the installed app's volume, ready to swap in. It reads the
    /// feed again first: a release's zip can be replaced after the check that
    /// found it, and its digest with it.
    func prepare(replacing appURL: URL) async throws -> URL {
        guard let update = try await latest() else { throw LaunchError(L("update.badDownload")) }
        let (file, response) = try await URLSession.shared.download(from: update.url)
        defer { try? FileManager.default.removeItem(at: file) }
        guard (response as? HTTPURLResponse)?.statusCode == 200, try Self.sha256(of: file) == update.sha256
        else { throw LaunchError(L("update.badDownload")) }

        let dir = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                              appropriateFor: appURL, create: true)
        try Self.run("/usr/bin/ditto", ["-x", "-k", file.path, dir.path])
        let newApp = dir.appendingPathComponent("\(appName).app")
        guard (try? Self.run("/usr/bin/codesign", ["--verify", "--strict", newApp.path])) != nil,
              let bundle = Bundle(url: newApp),
              bundle.bundleIdentifier == Bundle.main.bundleIdentifier,
              bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String == update.version
        else { throw LaunchError(L("update.badDownload")) }
        return newApp
    }

    private static func sha256(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    @discardableResult
    private static func run(_ tool: String, _ arguments: [String]) throws -> Int32 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw LaunchError("\(tool) exited \(process.terminationStatus)") }
        return process.terminationStatus
    }
}
