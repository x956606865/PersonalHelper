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
func actions(_ item: AXUIElement) -> [String] {
    var names: CFArray?
    AXUIElementCopyActionNames(item, &names)
    return names as? [String] ?? []
}

func namedAction(_ item: AXUIElement, _ name: String) -> Bool {
    for action in actions(item) {
        var description: CFString?
        AXUIElementCopyActionDescription(item, action as CFString, &description)
        if (action.contains(name) || (description as String?)?.contains(name) == true),
           AXUIElementPerformAction(item,action as CFString) == .success { return true }
    }
    let labels = [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute].compactMap { value(item,$0) as? String }
    if labels.contains(name), actions(item).contains(kAXPressAction as String),
       AXUIElementPerformAction(item,kAXPressAction as CFString) == .success { return true }
    for child in value(item,kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if namedAction(child,name) { return true }
    }
    return false
}

func chooseMenuAction(_ item: AXUIElement, name: String) -> Bool {
    if value(item,kAXRoleAttribute) as? String == kAXMenuRole { return namedAction(item,name) }
    for child in value(item,kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if chooseMenuAction(child,name:name) { return true }
    }
    return false
}

func notificationAction(_ item: AXUIElement, card: CGRect, name: String, center: AXUIElement) -> Bool {
    let hover = CGPoint(x:card.midX,y:card.midY)
    CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:hover,mouseButton:.left)?.post(tap:.cghidEventTap)
    Thread.sleep(forTimeInterval:0.4)
    var node = item
    // macOS can expose notification actions on the card or on its child options button.
    while let parent = value(node,kAXParentAttribute), let rect = bounds(parent as! AXUIElement),
          card.insetBy(dx:-10,dy:-10).contains(rect) {
        node = parent as! AXUIElement
    }
    if namedAction(node,name) { return true }
    for label in ["选项","選項","Options"] where namedAction(node,label) {
        Thread.sleep(forTimeInterval:0.4)
        return namedAction(node,name) || chooseMenuAction(center,name:name)
    }
    print("Target card actions:",actions(node))
    return false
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
        if CommandLine.arguments.count > 3 {
            let name = CommandLine.arguments[3]
            if notificationAction(item,card:card,name:name,center:AXUIElementCreateApplication(center.processIdentifier)) {
                print("Activated native notification action",name)
                exit(0)
            }
            fputs("Notification action unavailable.\n",stderr)
            exit(2)
        }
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
