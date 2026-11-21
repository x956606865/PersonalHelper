// Locate only the requested test banner in macOS Notification Center and click it.
import AppKit
import ApplicationServices

let title = CommandLine.arguments[1]
let imagePath = CommandLine.arguments[2]
func value(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    AXUIElementCopyAttributeValue(item, name as CFString, &result)
    return result
}
func bounds(_ item: AXUIElement) -> CGRect? {
    guard let pos = value(item, kAXPositionAttribute), let size = value(item, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero, extent = CGSize.zero
    guard AXValueGetValue(pos as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
    return CGRect(origin: point, size: extent)
}
func locate(_ item: AXUIElement, card: CGRect? = nil) -> (AXUIElement, CGRect, CGRect)? {
    if value(item, kAXRoleAttribute) as? String == kAXMenuBarRole { return nil }
    let box = bounds(item)
    let banner = box.flatMap { (230...650).contains($0.width) && (48...180).contains($0.height) ? $0 : nil } ?? card
    let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { value(item, $0) as? String }
    if labels.contains(where: { $0.contains(title) }), let box = box, let banner = banner { return (item,box,banner) }
    for child in value(item, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let found = locate(child, card: banner) { return found }
    }
    return nil
}
guard AXIsProcessTrusted() else { fatalError("macOS Accessibility access required") }
// A banner can be silenced by Focus or already have moved into Notification Center.
func openCenter() -> Bool {
    let screen = CGDisplayBounds(CGMainDisplayID())
    let point = CGPoint(x: screen.maxX - 35, y: 12)
    var button: AXUIElement?
    AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &button)
    guard let button, value(button, kAXIdentifierAttribute) as? String == "com.apple.menuextra.clock" else { return false }
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.06)
    }
    return true
}
let started = Date()
let deadline = started.addingTimeInterval(130)
var triedCenter = false
while Date() < deadline {
    if let center = NSRunningApplication.runningApplications(withBundleIdentifier:"com.apple.notificationcenterui").first,
       locate(AXUIElementCreateApplication(center.processIdentifier)) != nil {
        // The notification list animates in from the screen edge.
        Thread.sleep(forTimeInterval: 0.8)
        guard let (item, box, card) = locate(AXUIElementCreateApplication(center.processIdentifier)) else { continue }
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath:"/usr/sbin/screencapture")
        capture.arguments = ["-x","-R\(Int(card.minX)),\(Int(card.minY)),\(Int(card.width)),\(Int(card.height))",imagePath]
        try capture.run(); capture.waitUntilExit()
        var actions: CFArray?
        AXUIElementCopyActionNames(item, &actions)
        let names = actions as? [String] ?? []
        print("Matched notification actions", names, "frame", box)
        if names.contains(kAXPressAction as String), AXUIElementPerformAction(item, kAXPressAction as CFString) == .success { exit(0) }
        let point = CGPoint(x:card.minX + 78,y:card.midY)
        CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:point,mouseButton:.left)?.post(tap:.cghidEventTap)
        Thread.sleep(forTimeInterval:0.15)
        for type in [CGEventType.leftMouseDown,.leftMouseUp] {
            let event = CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)
            event?.setIntegerValueField(.mouseEventClickState, value: 1)
            event?.post(tap:.cghidEventTap)
            Thread.sleep(forTimeInterval:0.06)
        }
        exit(0)
    }
    if !triedCenter && Date().timeIntervalSince(started) > 26 {
        triedCenter = true
        if !openCenter() { fputs("Could not locate the menu bar clock.\n", stderr) }
    }
    Thread.sleep(forTimeInterval:0.2)
}
fputs("No matching Notification Center banner appeared.\n", stderr)
exit(1)
