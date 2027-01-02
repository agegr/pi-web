// The menu bar icon: the app icon's speech bubble, solid, with the π cut out.
// One color, so the menu bar tints it like the icons around it.

import AppKit

enum StatusIcon {
    private static let side: CGFloat = 18

    /// Plain, a template image. With a red dot (an update): not a template,
    /// which could hold no red, so the bubble takes the menu bar's text color,
    /// resolved at each draw, light or dark.
    static func image(badge: Bool = false) -> NSImage {
        let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { rect in
            (badge ? NSColor.labelColor : NSColor.black).setFill()
            bubble(in: rect).fill()
            if badge {
                let dot = NSRect(x: rect.maxX - 6, y: 0, width: 6, height: 6)
                // A gap around it: red on a black bubble hardly shows.
                NSGraphicsContext.current?.compositingOperation = .clear
                NSBezierPath(ovalIn: dot.insetBy(dx: -1, dy: -1)).fill()
                NSGraphicsContext.current?.compositingOperation = .sourceOver
                NSColor.systemRed.setFill()
                NSBezierPath(ovalIn: dot).fill()
            }
            return true
        }
        image.isTemplate = !badge
        return image
    }

    /// public/icons/icon-512.png as a path, in its own 512 points from the top left.
    static func bubble(in rect: NSRect) -> NSBezierPath {
        func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x, y: y) }

        let path = NSBezierPath(ovalIn: NSRect(x: 24, y: 12, width: 462, height: 458))
        path.move(to: point(170, 445))
        path.line(to: point(72, 494))
        path.curve(to: point(59, 482), controlPoint1: point(63, 498), controlPoint2: point(56, 491))
        path.line(to: point(86, 390))
        path.close()

        let pi = NSBezierPath()
        pi.move(to: point(198, 147))
        pi.line(to: point(374, 147))
        pi.curve(to: point(386, 159), controlPoint1: point(382, 147), controlPoint2: point(386, 151))
        pi.line(to: point(386, 180))
        pi.curve(to: point(373, 193), controlPoint1: point(386, 189), controlPoint2: point(381, 193))
        pi.line(to: point(329, 193))
        pi.curve(to: point(352, 336), controlPoint1: point(323, 270), controlPoint2: point(330, 328))
        pi.curve(to: point(362, 358), controlPoint1: point(364, 339), controlPoint2: point(367, 347))
        pi.curve(to: point(307, 363), controlPoint1: point(355, 378), controlPoint2: point(325, 381))
        pi.curve(to: point(287, 193), controlPoint1: point(280, 338), controlPoint2: point(280, 270))
        pi.line(to: point(242, 193))
        pi.curve(to: point(212, 352), controlPoint1: point(236, 258), controlPoint2: point(228, 314))
        pi.curve(to: point(159, 343), controlPoint1: point(196, 390), controlPoint2: point(146, 377))
        pi.curve(to: point(202, 193), controlPoint1: point(184, 300), controlPoint2: point(196, 250))
        pi.curve(to: point(153, 220), controlPoint1: point(176, 193), controlPoint2: point(165, 202))
        pi.curve(to: point(126, 210), controlPoint1: point(143, 235), controlPoint2: point(122, 227))
        pi.curve(to: point(198, 147), controlPoint1: point(133, 180), controlPoint2: point(160, 147))
        pi.close()

        // Against the bubble's direction, so it is a hole.
        path.append(pi.reversed)
        path.transform(using: AffineTransform(scaleByX: rect.width / 512, byY: rect.height / 512))
        path.transform(using: AffineTransform(translationByX: rect.minX, byY: rect.minY))
        return path
    }
}
