// The accessibility tests' screen reader: a test-only library loaded into the
// native desktop's own process that asks AppKit's accessibility objects what
// VoiceOver would hear — the NSAccessibility protocol AppKit's AX server
// calls to answer an AX client (role, label, value, frame, focus, children)
// — and performs AXPress and AXFocused through the same protocol. It runs on
// the desktop's thread between pumps, so no request can deadlock.
#import <AppKit/AppKit.h>

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
// The attribute API every accessibility object answers, AppKit's proxies
// included — what the AX server reads to answer a client.
static id attr(id element, NSString *name) {
  // The property protocol first (NSAccessibilityElement and friends), then
  // the attribute API (AppKit's own proxies) — as the AX server does.
  static NSDictionary<NSString *, NSString *> *properties = @{
    NSAccessibilityRoleAttribute : @"accessibilityRole",
    NSAccessibilitySubroleAttribute : @"accessibilitySubrole",
    NSAccessibilityRoleDescriptionAttribute : @"accessibilityRoleDescription",
    NSAccessibilityDescriptionAttribute : @"accessibilityLabel",
    NSAccessibilityTitleAttribute : @"accessibilityTitle",
    NSAccessibilityValueAttribute : @"accessibilityValue",
    NSAccessibilityChildrenAttribute : @"accessibilityChildren",
    NSAccessibilityFocusedUIElementAttribute : @"accessibilityFocusedUIElement",
  };
  @try {
    NSString *property = properties[name];
    if (property && [element respondsToSelector:NSSelectorFromString(property)])
      return [element valueForKey:property];
    if ([name isEqualToString:NSAccessibilityEnabledAttribute] &&
        [element respondsToSelector:@selector(isAccessibilityEnabled)])
      return @([element isAccessibilityEnabled]);
    if ([name isEqualToString:NSAccessibilityFocusedAttribute] &&
        [element respondsToSelector:@selector(isAccessibilityFocused)])
      return @([element isAccessibilityFocused]);
    if (([name isEqualToString:NSAccessibilityPositionAttribute] ||
         [name isEqualToString:NSAccessibilitySizeAttribute]) &&
        [element respondsToSelector:@selector(accessibilityFrame)]) {
      NSRect frame = [element accessibilityFrame];
      return [name isEqualToString:NSAccessibilityPositionAttribute]
                 ? [NSValue valueWithPoint:frame.origin]
                 : [NSValue valueWithSize:frame.size];
    }
    if ([element respondsToSelector:@selector(accessibilityAttributeValue:)])
      return [element accessibilityAttributeValue:name];
  } @catch (NSException *) {
  }
  return nil;
}

static NSArray *childrenOf(id element) {
  return NSAccessibilityUnignoredChildren(attr(element, NSAccessibilityChildrenAttribute) ?: @[]);
}

static NSString *nameOf(id element) {
  NSString *label = attr(element, NSAccessibilityDescriptionAttribute);
  if ([label isKindOfClass:NSString.class] && label.length) return label;
  NSString *title = attr(element, NSAccessibilityTitleAttribute);
  return [title isKindOfClass:NSString.class] ? title : @"";
}

static NSDictionary *describe(id element, int depth) {
  NSMutableDictionary *out = [NSMutableDictionary new];
  out[@"role"] = attr(element, NSAccessibilityRoleAttribute) ?: @"";
  NSString *subrole = attr(element, NSAccessibilitySubroleAttribute);
  if ([subrole isKindOfClass:NSString.class]) out[@"subrole"] = subrole;
  NSString *roleDescription = attr(element, NSAccessibilityRoleDescriptionAttribute);
  if ([roleDescription isKindOfClass:NSString.class]) out[@"roleDescription"] = roleDescription;
  out[@"name"] = nameOf(element);
  id value = attr(element, NSAccessibilityValueAttribute);
  if ([value isKindOfClass:NSString.class] || [value isKindOfClass:NSNumber.class]) out[@"value"] = value;
  NSNumber *enabled = attr(element, NSAccessibilityEnabledAttribute);
  if ([enabled isKindOfClass:NSNumber.class] && !enabled.boolValue) out[@"disabled"] = @YES;
  NSNumber *focused = attr(element, NSAccessibilityFocusedAttribute);
  if ([focused isKindOfClass:NSNumber.class] && focused.boolValue) out[@"focused"] = @YES;
  NSValue *position = attr(element, NSAccessibilityPositionAttribute);
  NSValue *size = attr(element, NSAccessibilitySizeAttribute);
  if ([position isKindOfClass:NSValue.class] && [size isKindOfClass:NSValue.class]) {
    NSPoint point = position.pointValue;
    NSSize extent = size.sizeValue;
    if (isfinite(point.x) && isfinite(point.y))
      out[@"frame"] = @[ @(point.x), @(point.y), @(extent.width), @(extent.height) ];
  }
  if ([element respondsToSelector:@selector(accessibilitySelectedTextRange)]) {
    NSRange range = [element accessibilitySelectedTextRange];
    if (range.location != NSNotFound) out[@"selectedRange"] = @[ @(range.location), @(range.length) ];
  }
  NSMutableArray *children = [NSMutableArray new];
  if (depth < 64)
    for (id child in childrenOf(element)) [children addObject:describe(child, depth + 1)];
  if (children.count) out[@"children"] = children;
  return out;
}

static id find(id element, NSString *name, int depth) {
  if ([nameOf(element) isEqualToString:name]) return element;
  if (depth > 64) return nil;
  for (id child in childrenOf(element)) {
    id found = find(child, name, depth + 1);
    if (found) return found;
  }
  return nil;
}

static int write(id object, char *out, int capacity) {
  NSData *data = nil;
  @try {
    data = [NSJSONSerialization dataWithJSONObject:object options:NSJSONWritingFragmentsAllowed error:nil];
  } @catch (NSException *exception) {
    NSLog(@"ax-inprocess: %@", exception);
    return 0;
  }
  if (!data) return 0;
  if ((int)data.length > capacity) return -(int)data.length;
  memcpy(out, data.bytes, data.length);
  return (int)data.length;
}

static NSWindow *desktopWindow(void) {
  for (NSWindow *window in NSApp.windows)
    if (window.isVisible) return window;
  return nil;
}

/** The desktop window's accessibility tree as JSON; negative: the size needed. */
extern "C" int ax_dump(char *out, int capacity) {
  @autoreleasepool {
    NSWindow *window = desktopWindow();
    if (!window) return 0;
    @try {
      return write(describe(window, 0), out, capacity);
    } @catch (NSException *exception) {
      fprintf(stderr, "ax-inprocess dump: %s\n", exception.description.UTF8String);
      return 0;
    }
  }
}

/** The element the application reports focused, as JSON ("null" for none). */
extern "C" int ax_focused(char *out, int capacity) {
  @autoreleasepool {
    @try {
      id focused = NSApp.accessibilityApplicationFocusedUIElement ?: attr(NSApp, NSAccessibilityFocusedUIElementAttribute);
      return write(focused ? describe(focused, 64) : (id)NSNull.null, out, capacity);
    } @catch (NSException *exception) {
      fprintf(stderr, "ax-inprocess focused: %s\n", exception.description.UTF8String);
      return 0;
    }
  }
}

/** AXPress (0) or AXFocused (1) on the first element named `name`. Returns
 *  1 when performed, 0 when nothing has that name. */
extern "C" int ax_act(const char *name, int action) {
  @autoreleasepool {
    id target = find(desktopWindow(), @(name), 0);
    if (!target) return 0;
    @try {
      if (action == 0) {
        if ([target respondsToSelector:@selector(accessibilityPerformPress)])
          return [target accessibilityPerformPress] ? 1 : -1;
        if (![[target accessibilityActionNames] containsObject:NSAccessibilityPressAction]) return -1;
        [target accessibilityPerformAction:NSAccessibilityPressAction];
        return 1;
      }
      if ([target respondsToSelector:@selector(setAccessibilityFocused:)]) {
        if (![target isAccessibilitySelectorAllowed:@selector(setAccessibilityFocused:)]) return -1;
        [target setAccessibilityFocused:YES];
        return 1;
      }
      if (![target accessibilityIsAttributeSettable:NSAccessibilityFocusedAttribute]) return -1;
      [target accessibilitySetValue:@YES forAttribute:NSAccessibilityFocusedAttribute];
      return 1;
    } @catch (NSException *exception) {
      fprintf(stderr, "ax-inprocess act: %s\n", exception.description.UTF8String);
      return -2;
    }
  }
}
/** On the focused element: select `length` characters at `location`
 *  (AXSelectedTextRange), or replace the selection with `text`
 *  (AXSelectedText) when `text` is given. 1 when performed. */
extern "C" int ax_text(int location, int length, const char *text) {
  @autoreleasepool {
    id focused = NSApp.accessibilityApplicationFocusedUIElement;
    if (!focused) return 0;
    if (text) {
      if (![focused isAccessibilitySelectorAllowed:@selector(setAccessibilitySelectedText:)]) return -1;
      [focused setAccessibilitySelectedText:@(text)];
      return 1;
    }
    if (![focused isAccessibilitySelectorAllowed:@selector(setAccessibilitySelectedTextRange:)]) return -1;
    [focused setAccessibilitySelectedTextRange:NSMakeRange((NSUInteger)location, (NSUInteger)length)];
    return 1;
  }
}
#pragma clang diagnostic pop
