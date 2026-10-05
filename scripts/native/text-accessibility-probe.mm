#import <AppKit/AppKit.h>
extern "C" int ax_select(int windowId, unsigned long start, unsigned long length) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.lastObject;
      if (![[element accessibilityRole] isEqualToString:NSAccessibilityTextFieldRole]) return 0;
      [element setAccessibilitySelectedTextRange:NSMakeRange(start, length)];
      return 1;
    }
    return 0;
  }
}
extern "C" int ax_replace(int windowId, const void *bytes, unsigned long length) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.lastObject;
      NSString *text = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
      if (!element || !text) return 0;
      [element setAccessibilitySelectedText:text];
      return 1;
    }
    return 0;
  }
}
