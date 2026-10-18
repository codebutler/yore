// Test-only OS-queued input. This is not physical HID acceptance.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <initializer_list>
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

// Finder-origin acceptance needs the selected file's actual screen rectangle;
// Finder view modes and window sizes make a hard-coded source point unreliable.
static AXUIElementRef finderWindow(const char *folder) {
  NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.finder"];
  if (!apps.count) return nullptr;
  AXUIElementRef app = AXUIElementCreateApplication(((NSRunningApplication *)apps.firstObject).processIdentifier);
  CFTypeRef windows = nullptr;
  AXUIElementRef result = nullptr;
  if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &windows) == kAXErrorSuccess &&
      windows && CFGetTypeID(windows) == CFArrayGetTypeID()) {
    NSString *expected = [NSString stringWithUTF8String:folder];
    for (CFIndex i = 0; i < CFArrayGetCount((CFArrayRef)windows); i++) {
      AXUIElementRef window = (AXUIElementRef)CFArrayGetValueAtIndex((CFArrayRef)windows, i);
      CFTypeRef title = nullptr;
      if (AXUIElementCopyAttributeValue(window, kAXTitleAttribute, &title) == kAXErrorSuccess &&
          title && CFGetTypeID(title) == CFStringGetTypeID() &&
          [(__bridge NSString *)title isEqualToString:expected]) result = (AXUIElementRef)CFRetain(window);
      if (title) CFRelease(title);
      if (result) break;
    }
  }
  if (windows) CFRelease(windows);
  CFRelease(app);
  return result;
}

static bool elementFrame(AXUIElementRef element, double *out) {
  CFTypeRef position = nullptr, size = nullptr;
  AXError ep = AXUIElementCopyAttributeValue(element, kAXPositionAttribute, &position);
  AXError es = AXUIElementCopyAttributeValue(element, kAXSizeAttribute, &size);
  bool ok = false;
  if (ep == kAXErrorSuccess && es == kAXErrorSuccess && position && size &&
      CFGetTypeID(position) == AXValueGetTypeID() && CFGetTypeID(size) == AXValueGetTypeID()) {
    CGPoint point; CGSize dimensions;
    if (AXValueGetValue((AXValueRef)position, kAXValueTypeCGPoint, &point) &&
        AXValueGetValue((AXValueRef)size, kAXValueTypeCGSize, &dimensions)) {
      out[0] = point.x; out[1] = point.y;
      out[2] = dimensions.width; out[3] = dimensions.height;
      ok = true;
    }
  }
  if (position) CFRelease(position);
  if (size) CFRelease(size);
  return ok;
}

static bool selectedFrame(AXUIElementRef element, bool selectedByParent, int depth, double *out) {
  if (depth > 12) return false;
  CFTypeRef selected = nullptr;
  AXUIElementCopyAttributeValue(element, kAXSelectedAttribute, &selected);
  bool isSelected = selected && CFGetTypeID(selected) == CFBooleanGetTypeID() &&
      CFBooleanGetValue((CFBooleanRef)selected);
  if (selected) CFRelease(selected);
  if ((selectedByParent || isSelected) && elementFrame(element, out) && out[2] > 0 && out[3] > 0)
    return true;
  for (CFStringRef attribute : {kAXSelectedChildrenAttribute, kAXChildrenAttribute}) {
    CFTypeRef children = nullptr;
    if (AXUIElementCopyAttributeValue(element, attribute, &children) != kAXErrorSuccess || !children)
      continue;
    if (CFGetTypeID(children) == CFArrayGetTypeID()) {
      CFArrayRef list = (CFArrayRef)children;
      for (CFIndex i = 0; i < CFArrayGetCount(list); i++) {
        CFTypeRef child = CFArrayGetValueAtIndex(list, i);
        if (child && CFGetTypeID(child) == AXUIElementGetTypeID() &&
            selectedFrame((AXUIElementRef)child, CFEqual(attribute, kAXSelectedChildrenAttribute), depth + 1, out)) {
          CFRelease(children);
          return true;
        }
      }
    }
    CFRelease(children);
  }
  return false;
}

extern "C" int finder_selected_frame(const char *folder, double *out) {
  @autoreleasepool {
    AXUIElementRef window = finderWindow(folder);
    if (!window) return 0;
    int found = selectedFrame(window, false, 0, out);
    CFRelease(window);
    return found;
  }
}

extern "C" int finder_place_window(const char *folder, double x, double y, double width,
                                   double height, double *previous) {
  @autoreleasepool {
    AXUIElementRef window = finderWindow(folder);
    if (!window) return 0;
    if (previous) elementFrame(window, previous);
    CGPoint point = CGPointMake(x, y);
    CGSize dimensions = CGSizeMake(width, height);
    AXValueRef position = AXValueCreate(kAXValueTypeCGPoint, &point);
    AXValueRef size = AXValueCreate(kAXValueTypeCGSize, &dimensions);
    AXError ep = AXUIElementSetAttributeValue(window, kAXPositionAttribute, position);
    AXError es = AXUIElementSetAttributeValue(window, kAXSizeAttribute, size);
    CFRelease(position); CFRelease(size); CFRelease(window);
    return ep == kAXErrorSuccess && es == kAXErrorSuccess;
  }
}

extern "C" int finder_close_window(const char *folder) {
  @autoreleasepool {
    AXUIElementRef window = finderWindow(folder);
    if (!window) return 0;
    CFTypeRef button = nullptr;
    AXError found = AXUIElementCopyAttributeValue(window, kAXCloseButtonAttribute, &button);
    AXError pressed = found == kAXErrorSuccess && button && CFGetTypeID(button) == AXUIElementGetTypeID()
        ? AXUIElementPerformAction((AXUIElementRef)button, kAXPressAction)
        : found;
    if (button) CFRelease(button);
    CFRelease(window);
    return pressed == kAXErrorSuccess;
  }
}
