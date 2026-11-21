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

// Finder chooses its file operation from the source's advertised operations.
@interface ShelfMoveSource : NSObject <NSDraggingSource>
@property napi_env env;
@property napi_deferred completion;
@end

static ShelfMoveSource *activeMove;
@implementation ShelfMoveSource
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    return context == NSDraggingContextOutsideApplication ? NSDragOperationMove : NSDragOperationNone;
}
- (BOOL)ignoreModifierKeysForDraggingSession:(NSDraggingSession *)session { return YES; }
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
    napi_handle_scope scope;
    napi_open_handle_scope(self.env, &scope);
    napi_value moved;
    napi_get_boolean(self.env, operation == NSDragOperationMove, &moved);
    napi_resolve_deferred(self.env, self.completion, moved);
    napi_close_handle_scope(self.env, scope);
    activeMove = nil;
}
@end

static napi_value moveFile(napi_env env, napi_callback_info info) {
    size_t argc = 2, length = 0, size = 0;
    napi_value args[2];
    void *handle = NULL;
    napi_get_cb_info(env, info, &argc, args, NULL, NULL);
    if (activeMove || argc != 2 || napi_get_buffer_info(env, args[0], &handle, &size) != napi_ok ||
        size != sizeof(void *) || napi_get_value_string_utf8(env, args[1], NULL, 0, &length) != napi_ok) {
        napi_throw_error(env, NULL, "无法开始移动文件");
        return NULL;
    }
    NSMutableData *bytes = [NSMutableData dataWithLength:length + 1];
    napi_get_value_string_utf8(env, args[1], bytes.mutableBytes, bytes.length, &length);
    NSString *path = [[NSString alloc] initWithBytes:bytes.bytes length:length encoding:NSUTF8StringEncoding];
    NSView *view = (__bridge NSView *)(*(void **)handle);
    NSWindow *window = view.window;
    NSPoint mouse = window.mouseLocationOutsideOfEventStream;
    if (!window || !(NSEvent.pressedMouseButtons & 1)) {
        napi_value canceled;
        napi_get_boolean(env, false, &canceled);
        return canceled;
    }
    NSEvent *event = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged location:mouse modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:[NSURL fileURLWithPath:path]];
    NSPoint origin = [view convertPoint:mouse fromView:nil];
    [item setDraggingFrame:NSMakeRect(origin.x - 20, origin.y - 20, 40, 40)
                  contents:[NSWorkspace.sharedWorkspace iconForFile:path]];
    napi_value promise;
    napi_deferred completion;
    napi_create_promise(env, &completion, &promise);
    activeMove = [ShelfMoveSource new];
    activeMove.env = env;
    activeMove.completion = completion;
    [view beginDraggingSessionWithItems:@[item] event:event source:activeMove];
    return promise;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor properties[] = {
        { .utf8name = "moveFile", .method = moveFile },
        { .utf8name = "draggingFile", .method = draggingFile },
        { .utf8name = "fullscreenDisplays", .method = fullscreenDisplays }
    };
    napi_define_properties(env, exports, 3, properties);
    return exports;
}
