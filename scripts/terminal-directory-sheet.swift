// Send the panel's standard keyboard shortcuts only to the packaged test process.
import AppKit
import CoreGraphics
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
guard CGPreflightPostEventAccess() else {
    throw NSError(domain: "Test runner cannot post keyboard events", code: 1)
}
guard let app = NSRunningApplication(processIdentifier: pid), app.activate(options: []) else {
    throw NSError(domain: "Test window could not be activated", code: 2)
}
func press(_ key: CGKeyCode, flags: CGEventFlags = [], text: String? = nil) {
    precondition(NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, "Test app lost keyboard focus")
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)!
        event.flags = flags
        if let text {
            let units = Array(text.utf16)
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        event.post(tap: .cghidEventTap)
    }
    Thread.sleep(forTimeInterval: 0.5)
}

Thread.sleep(forTimeInterval: 0.4)
if CommandLine.arguments.count == 2 {
    press(53) // Escape
} else {
    press(5, flags: [.maskCommand, .maskShift]) // Go to Folder
    press(0, flags: .maskCommand) // Select any prefilled path
    press(0, text: CommandLine.arguments[2])
    press(36) // Go to the directory
    press(36) // Choose it
}
