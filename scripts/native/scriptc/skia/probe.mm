#import <AppKit/AppKit.h>
extern "C" int ysc_probe_tree_frame(int windowId, double *out, unsigned long bytes) {
  @autoreleasepool {
    if (bytes < 4 * sizeof(double)) return -1;
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.firstObject;
      if (!element) return 0;
      NSRect frame = [element accessibilityFrame];
      out[0] = frame.origin.x; out[1] = frame.origin.y;
      out[2] = frame.size.width; out[3] = frame.size.height;
      return 1;
    }
    return 0;
  }
}
