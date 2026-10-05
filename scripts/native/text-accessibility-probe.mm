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
extern "C" int ax_ranges(int windowId, double *out, unsigned long bytes) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.lastObject;
      NSArray<NSValue *> *ranges = [element accessibilitySelectedTextRanges];
      if (bytes < ranges.count * 2 * sizeof(double)) return -2;
      for (NSUInteger i = 0; i < ranges.count; i++) {
        out[i * 2] = ranges[i].rangeValue.location;
        out[i * 2 + 1] = ranges[i].rangeValue.length;
      }
      return ranges.count;
    }
    return 0;
  }
}
extern "C" int ax_select_multiple(int windowId) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.lastObject;
      if (!element) return 0;
      [element setAccessibilitySelectedTextRanges:@[ [NSValue valueWithRange:NSMakeRange(4,3)], [NSValue valueWithRange:NSMakeRange(0,3)] ]];
      return 1;
    }
    return 0;
  }
}
extern "C" int ax_line(int windowId, int index, double *out, unsigned long bytes) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.lastObject;
      if (!element || ![element isAccessibilitySelectorAllowed:@selector(accessibilityLineForIndex:)]) return -2;
      NSInteger line = [element accessibilityLineForIndex:index];
      if (line == NSNotFound) return -1;
      if (bytes < 2 * sizeof(double)) return -3;
      NSRange range = [element accessibilityRangeForLine:line];
      out[0] = range.location;
      out[1] = range.length;
      return (int)line;
    }
    return -2;
  }
}
extern "C" int ax_frame(int windowId, unsigned long start, unsigned long length, double *out, unsigned long bytes) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      NSView *view = window.contentView;
      id element = view.accessibilityChildren.lastObject;
      if (!element || ![element isAccessibilitySelectorAllowed:@selector(accessibilityFrameForRange:)]) return 0;
      if (bytes < 4 * sizeof(double)) return -1;
      NSRect screen = [element accessibilityFrameForRange:NSMakeRange(start, length)];
      if (NSEqualRects(screen, NSZeroRect)) return 0;
      NSRect local = [view convertRect:[window convertRectFromScreen:screen] fromView:nil];
      if (!view.isFlipped) local.origin.y = view.bounds.size.height - NSMaxY(local);
      out[0] = local.origin.x; out[1] = local.origin.y;
      out[2] = local.size.width; out[3] = local.size.height;
      return 1;
    }
    return 0;
  }
}
extern "C" int ax_hit(int windowId, double x, double y, double *out, unsigned long bytes) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      NSView *view = window.contentView;
      id element = view.accessibilityChildren.lastObject;
      if (!element || ![element isAccessibilitySelectorAllowed:@selector(accessibilityRangeForPosition:)]) return 0;
      if (bytes < 2 * sizeof(double)) return -1;
      NSPoint point = NSMakePoint(x, view.isFlipped ? y : view.bounds.size.height - y);
      NSPoint screen = [window convertPointToScreen:[view convertPoint:point toView:nil]];
      NSRange range = [element accessibilityRangeForPosition:screen];
      if (range.location == NSNotFound) return 0;
      out[0] = range.location; out[1] = range.length;
      return 1;
    }
    return 0;
  }
}

extern "C" int ax_label(int windowId, const void *bytes, unsigned long length) {
  @autoreleasepool {
    for (NSWindow *window in NSApp.windows) {
      if (window.windowNumber != windowId) continue;
      id element = window.contentView.accessibilityChildren.lastObject;
      NSString *expected = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
      return element && expected && [[element accessibilityLabel] isEqualToString:expected];
    }
    return 0;
  }
}
