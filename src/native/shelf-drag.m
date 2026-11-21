// The named drag pasteboard is separate from the user's general clipboard.
// Inspect format names only, even if a drag contains a large or promised file.
#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <node_api.h>

static napi_value draggingFile(napi_env env, napi_callback_info info) {
    static NSInteger previous = -1;
    static BOOL eligible = NO;
    @autoreleasepool {
        NSPasteboard *board = [NSPasteboard pasteboardWithName:NSPasteboardNameDrag];
        NSInteger generation = board.changeCount;
        BOOL down = (NSEvent.pressedMouseButtons & 1) != 0;
        if (!down || previous < 0) eligible = NO;
        else if (generation != previous) {
            eligible = NO;
            for (NSPasteboardType type in board.types) {
                if ([type isEqualToString:NSPasteboardTypeFileURL] ||
                    [type isEqualToString:@"NSFilenamesPboardType"] ||
                    [type isEqualToString:@"NSFilesPromisePboardType"] ||
                    [type isEqualToString:@"com.apple.pasteboard.promised-file-url"] ||
                    [[UTType typeWithIdentifier:type] conformsToType:UTTypeImage]) {
                    eligible = YES;
                    break;
                }
            }
        }
        previous = generation;
        napi_value value;
        napi_get_boolean(env, eligible, &value);
        return value;
    }
}

// Inspect bounds and layers only. A maximized window leaves the menu bar or
// Dock visible; a fullscreen or borderless game covers the display itself.
static napi_value fullscreenDisplays(napi_env env, napi_callback_info info) {
    napi_value result;
    napi_create_array(env, &result);
    @autoreleasepool {
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        pid_t front = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
        uint32_t index = 0;
        for (NSScreen *screen in NSScreen.screens) {
            NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
            CGRect display = CGDisplayBounds(number.unsignedIntValue);
            CGPoint center = CGPointMake(CGRectGetMidX(display), CGRectGetMidY(display));
            for (NSDictionary *window in windows) {
                int layer = [window[(__bridge NSString *)kCGWindowLayer] intValue];
                CGRect rect;
                if (layer != 0 && [window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != front) continue;
                if (layer < 0 || [window[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0 ||
                    !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString *)kCGWindowBounds], &rect) ||
                    !CGRectContainsPoint(rect, center)) continue;
                // Small floating panels do not replace the application behind them.
                if (CGRectContainsRect(CGRectInset(rect, -1, -1), display)) {
                    // System overlays (such as drag images) can span the desktop.
                    if (layer == CGWindowLevelForKey(kCGDraggingWindowLevelKey)) continue;
                    napi_value id;
                    napi_create_uint32(env, number.unsignedIntValue, &id);
                    napi_set_element(env, result, index++, id);
                    break;
                }
                if (layer == 0) break;
            }
        }
    }
    return result;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor properties[] = {
        { .utf8name = "draggingFile", .method = draggingFile },
        { .utf8name = "fullscreenDisplays", .method = fullscreenDisplays }
    };
    napi_define_properties(env, exports, 2, properties);
    return exports;
}
