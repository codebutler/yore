// Test-only OS-queued input. This is not physical HID acceptance.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
extern "C" int pointer_global(int type, double x, double y, int pid) {
  CGWarpMouseCursorPosition(CGPointMake(x, y));
  CGEventRef event = CGEventCreateMouseEvent(nullptr, (CGEventType)type, CGPointMake(x, y), kCGMouseButtonLeft);
  if (pid) CGEventPostToPid(pid, event); else CGEventPost(kCGSessionEventTap, event);
  CFRelease(event);
  return AXIsProcessTrusted();
}
extern "C" double screen_height() { return NSScreen.screens.firstObject.frame.size.height; }
extern "C" void activate_source(double x, double y) {
  @autoreleasepool {
    NSWindow *window = NSApp.keyWindow ?: NSApp.windows.firstObject;
    [NSApp activateIgnoringOtherApps:YES];
    [window makeKeyAndOrderFront:nil];
    NSPoint point = [window convertPointToScreen:NSMakePoint(x, window.contentView.bounds.size.height - y)];
    pointer_global(kCGEventMouseMoved, point.x, NSScreen.screens.firstObject.frame.size.height - point.y, 0);
    fprintf(stderr, "ACTIVATE active=%d window=%ld key=%d visible=%d\n", NSApp.active, (long)window.windowNumber, window.keyWindow, window.visible);
  }
}
extern "C" void escape(int pid) {
  for (int down = 1; down >= 0; --down) {
    CGEventRef event = CGEventCreateKeyboardEvent(nullptr, 53, down);
    CGEventPostToPid(pid, event);
    CFRelease(event);
  }
}

extern "C" int console_available() {
  NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
  return session && ![session[@"CGSSessionScreenIsLocked"] boolValue] &&
      [session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue];
}
