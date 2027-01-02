// Shown once, the first time the user opens the app: a popover under the menu
// bar icon. The app has no window and no Dock icon, and the page takes the
// screen as soon as it opens, so nothing else says where the menu is.

import AppKit

final class Hint {
    private static let shownKey = "hintShown"
    private let popover = NSPopover()

    /// `opensPage`: not after an update, whose pages are open already.
    /// A new icon takes a moment to get its place in the menu bar. One the
    /// menu bar hides (too little room, turned off in System Settings) has
    /// nothing to point at: the next start tries again.
    func showOnce(at button: NSStatusBarButton, opensPage: Bool) {
        guard !defaults.bool(forKey: Self.shownKey) else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [self] in
            guard button.window?.occlusionState.contains(.visible) == true else { return }
            defaults.set(true, forKey: Self.shownKey)
            popover.contentViewController = NSViewController()
            popover.contentViewController?.view = content(opensPage: opensPage)
            // Until the user closes it: the browser coming to the front must not.
            popover.behavior = .applicationDefined
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        }
    }

    /// By a click anywhere on it, or on the icon.
    @objc func close() {
        popover.close()
    }

    private func content(opensPage: Bool) -> NSView {
        let title = NSTextField(wrappingLabelWithString: opensPage ? L("hint.title") : appName)
        title.font = .boldSystemFont(ofSize: NSFont.systemFontSize)
        let detail = NSTextField(wrappingLabelWithString: L("hint.menuBar"))
        let button = NSButton(title: L("button.ok"), target: self, action: #selector(close))
        let view = NSView()
        for part in [title, detail, button] {
            part.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(part)
        }
        for label in [title, detail] {
            label.isSelectable = false
            label.widthAnchor.constraint(equalToConstant: 260).isActive = true
            label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16).isActive = true
            label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16).isActive = true
        }
        NSLayoutConstraint.activate([
            title.topAnchor.constraint(equalTo: view.topAnchor, constant: 14),
            detail.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 6),
            button.topAnchor.constraint(equalTo: detail.bottomAnchor, constant: 12),
            button.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            view.bottomAnchor.constraint(equalTo: button.bottomAnchor, constant: 14),
        ])
        view.addGestureRecognizer(NSClickGestureRecognizer(target: self, action: #selector(close)))
        return view
    }
}
