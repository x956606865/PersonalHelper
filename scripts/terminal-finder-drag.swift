// Drive the actual Finder mouse gesture for the packaged terminal acceptance test.
import AppKit
import ApplicationServices

func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(item, name as CFString, &value)
    return value
}

func location(_ item: AXUIElement, named filename: String) -> CGPoint? {
    let names = [filename, (filename as NSString).deletingPathExtension]
    let labels = [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].compactMap { attribute(item, $0) as? String }
    if labels.contains(where: names.contains),
       let position = attribute(item, kAXPositionAttribute),
       let size = attribute(item, kAXSizeAttribute) {
        var origin = CGPoint.zero, extent = CGSize.zero
        AXValueGetValue(position as! AXValue, .cgPoint, &origin)
        AXValueGetValue(size as! AXValue, .cgSize, &extent)
        if extent.width > 0 && extent.height > 0 {
            return CGPoint(x: origin.x + 6, y: origin.y + extent.height / 2)
        }
    }
    for child in attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let point = location(child, named: filename) { return point }
    }
    return nil
}

func mouse(_ type: CGEventType, at point: CGPoint) {
    let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    event.post(tap: .cghidEventTap)
}
let file = URL(fileURLWithPath: CommandLine.arguments[1])
let end = CGPoint(x: Double(CommandLine.arguments[2])!, y: Double(CommandLine.arguments[3])!)
let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first!
let app = AXUIElementCreateApplication(finder.processIdentifier)
var source: CGPoint?
for _ in 0..<40 {
    let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    if let window = windows.first(where: { attribute($0, kAXTitleAttribute) as? String == file.deletingLastPathComponent().lastPathComponent }) {
        source = location(window, named: file.lastPathComponent)
    }
    if source != nil { break }
    Thread.sleep(forTimeInterval: 0.1)
}
guard let start = source else { throw NSError(domain: "Could not locate selected test file in Finder", code: 1) }
mouse(.mouseMoved, at: start)
Thread.sleep(forTimeInterval: 0.1)
mouse(.leftMouseDown, at: start)
Thread.sleep(forTimeInterval: 0.15)
for dx in 1...10 {
    mouse(.leftMouseDragged, at: CGPoint(x: start.x + Double(dx), y: start.y))
    Thread.sleep(forTimeInterval: 0.02)
}
for step in 1...36 {
    let t = Double(step) / 36
    mouse(.leftMouseDragged, at: CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t))
    Thread.sleep(forTimeInterval: 0.025)
}
Thread.sleep(forTimeInterval: 0.25)
mouse(.leftMouseUp, at: end)
