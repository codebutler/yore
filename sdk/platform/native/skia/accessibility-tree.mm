#import "accessibility-tree.h"

// One accessible widget. Its properties are the last snapshot's; actions go
// back to the shared renderer, which owns every change.
@interface YoreAccessibleElement : NSAccessibilityElement
@property(nonatomic) uint64_t root;
@property(nonatomic) uint64_t widget;
@property(nonatomic, copy) NSString *treeRole;
@property(nonatomic) BOOL disabled;
@property(nonatomic) BOOL focusedNow;
@property(nonatomic, copy) void (^action)(int kind, uint64_t root, uint64_t widget);
@property(nonatomic, copy) NSRect (^frameQuery)(uint64_t root, uint64_t widget);
@end

static NSString *axRole(NSString *role) {
  static NSDictionary<NSString *, NSString *> *roles;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    roles = @{
      @"window" : NSAccessibilityGroupRole,
      @"dialog" : NSAccessibilityGroupRole,
      @"button" : NSAccessibilityButtonRole,
      @"link" : NSAccessibilityLinkRole,
      @"checkbox" : NSAccessibilityCheckBoxRole,
      @"radio" : NSAccessibilityRadioButtonRole,
      @"radiogroup" : NSAccessibilityRadioGroupRole,
      @"textbox" : NSAccessibilityTextFieldRole,
      @"textarea" : NSAccessibilityTextAreaRole,
      @"slider" : NSAccessibilitySliderRole,
      @"progressbar" : NSAccessibilityProgressIndicatorRole,
      @"image" : NSAccessibilityImageRole,
      @"separator" : NSAccessibilitySplitterRole,
      @"statictext" : NSAccessibilityStaticTextRole,
      @"heading" : @"AXHeading",
      @"group" : NSAccessibilityGroupRole,
      @"list" : NSAccessibilityListRole,
      @"listitem" : NSAccessibilityGroupRole,
      @"listbox" : NSAccessibilityListRole,
      @"option" : NSAccessibilityStaticTextRole,
      @"tree" : NSAccessibilityOutlineRole,
      @"treeitem" : NSAccessibilityRowRole,
      @"table" : NSAccessibilityTableRole,
      @"grid" : NSAccessibilityTableRole,
      @"rowgroup" : NSAccessibilityGroupRole,
      @"row" : NSAccessibilityRowRole,
      @"cell" : NSAccessibilityCellRole,
      @"gridcell" : NSAccessibilityCellRole,
      @"columnheader" : NSAccessibilityCellRole,
      @"menu" : NSAccessibilityMenuRole,
      @"menuitem" : NSAccessibilityMenuItemRole,
      @"tab" : NSAccessibilityRadioButtonRole,
      @"tablist" : NSAccessibilityTabGroupRole,
      @"tabpanel" : NSAccessibilityGroupRole,
      @"toolbar" : NSAccessibilityToolbarRole,
      @"navigation" : NSAccessibilityGroupRole,
      @"search" : NSAccessibilityGroupRole,
      @"status" : NSAccessibilityGroupRole,
      @"tooltip" : NSAccessibilityGroupRole,
    };
  });
  return roles[role] ?: NSAccessibilityGroupRole;
}

static BOOL pressable(NSString *role) {
  static NSSet<NSString *> *roles;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    roles = [NSSet setWithArray:@[ @"button", @"link", @"checkbox", @"radio", @"tab", @"menuitem",
                                   @"option", @"treeitem" ]];
  });
  return [roles containsObject:role];
}

@implementation YoreAccessibleElement
- (NSRect)accessibilityFrame {
  return self.frameQuery ? self.frameQuery(self.root, self.widget) : NSZeroRect;
}
- (BOOL)isAccessibilityEnabled { return !self.disabled; }
- (BOOL)isAccessibilityFocused { return self.focusedNow; }
- (void)setAccessibilityFocused:(BOOL)focused {
  if (focused && self.action && !self.disabled) self.action(1, self.root, self.widget);
}
- (BOOL)accessibilityPerformPress {
  if (!self.action || self.disabled || !pressable(self.treeRole)) return NO;
  self.action(0, self.root, self.widget);
  return YES;
}
- (BOOL)isAccessibilitySelectorAllowed:(SEL)selector {
  if (selector == @selector(accessibilityPerformPress)) return pressable(self.treeRole) && !self.disabled;
  if (selector == @selector(setAccessibilityFocused:)) return self.action != nil && !self.disabled;
  return [super isAccessibilitySelectorAllowed:selector];
}
@end

@implementation YoreAccessibilityTree {
  __weak NSView *_view;
  YoreTextAccessibilityPeer *_text;
  void (^_action)(int, uint64_t, uint64_t);
  NSMutableDictionary<NSString *, YoreAccessibleElement *> *_elements;
  NSArray *_roots;
  NSString *_focusedKey;
  BOOL (^_frame)(uint64_t, uint64_t, NSRect *);
  NSRect (^_frameQuery)(uint64_t, uint64_t);
}

- (instancetype)initWithView:(NSView *)view
                        text:(YoreTextAccessibilityPeer *)text
                      action:(void (^)(int, uint64_t, uint64_t))action {
  self = [super init];
  if (self) {
    _view = view;
    _text = text;
    _action = [action copy];
    _elements = [NSMutableDictionary new];
    __weak YoreAccessibilityTree *weakSelf = self;
    // The text peer's element replaces the focused field's own; re-place it
    // whenever the peer makes or drops one.
    [text setPlacement:^{
      YoreAccessibilityTree *strong = weakSelf;
      if (strong) [strong applyRoots:strong->_roots ?: @[]];
    }];
  }
  return self;
}

- (void)setFrame:(BOOL (^)(uint64_t, uint64_t, NSRect *))frame {
  _frame = [frame copy];
  __weak YoreAccessibilityTree *weakSelf = self;
  _frameQuery = frame ? [^NSRect(uint64_t root, uint64_t widget) {
    YoreAccessibilityTree *strong = weakSelf;
    NSView *view = strong ? strong->_view : nil;
    NSRect local = NSZeroRect;
    if (!view.window || !NSThread.isMainThread || !strong->_frame || !strong->_frame(root, widget, &local))
      return NSZeroRect;
    if (!view.isFlipped) local.origin.y = view.bounds.size.height - NSMaxY(local);
    return [view.window convertRectToScreen:[view convertRect:local toView:nil]];
  } copy] : nil;
  for (YoreAccessibleElement *element in _elements.allValues) element.frameQuery = _frameQuery;
}

- (id)elementFor:(NSDictionary *)node root:(uint64_t)root parent:(id)parent seen:(NSMutableSet *)seen
         changed:(BOOL *)changed focused:(id *)focused {
  uint64_t widget = [node[@"id"] unsignedLongLongValue];
  NSString *key = [NSString stringWithFormat:@"%llu:%llu", root, widget];
  [seen addObject:key];
  NSAccessibilityElement *textElement = _text.element;
  if ([node[@"focused"] boolValue] && [node[@"editor"] boolValue] && textElement) {
    textElement.accessibilityParent = parent;
    *focused = textElement;
    return textElement;
  }
  YoreAccessibleElement *element = _elements[key];
  if (!element) {
    element = [YoreAccessibleElement new];
    element.root = root;
    element.widget = widget;
    element.action = _action;
    element.frameQuery = _frameQuery;
    _elements[key] = element;
    *changed = YES;
  }
  NSString *role = node[@"role"];
  NSString *name = node[@"name"];
  if (![element.treeRole isEqualToString:role]) *changed = YES;
  element.treeRole = role;
  element.accessibilityParent = parent;
  element.accessibilityRole = axRole(role);
  if ([role isEqualToString:@"tab"]) element.accessibilitySubrole = NSAccessibilityTabButtonSubrole;
  if ([node[@"protected"] boolValue])
    element.accessibilitySubrole = NSAccessibilitySecureTextFieldSubrole;
  if ([role isEqualToString:@"window"]) element.accessibilityRoleDescription = @"window";
  if ([role isEqualToString:@"dialog"]) element.accessibilityRoleDescription = @"dialog";
  element.accessibilityLabel = name;
  element.accessibilityHelp = node[@"description"];
  element.disabled = [node[@"disabled"] boolValue];
  element.focusedNow = [node[@"focused"] boolValue];
  if (element.focusedNow) *focused = element;
  id value = nil;
  if ([role isEqualToString:@"checkbox"] || [role isEqualToString:@"radio"] ||
      [role isEqualToString:@"tab"])
    value = @([node[@"checked"] boolValue] || [node[@"selected"] boolValue]);
  else if ([role isEqualToString:@"statictext"] || [role isEqualToString:@"heading"])
    value = name;
  else if ([node[@"value"] isKindOfClass:NSString.class])
    value = [role isEqualToString:@"slider"] || [role isEqualToString:@"progressbar"]
                ? @([node[@"value"] doubleValue])
                : node[@"value"];
  if (![element.accessibilityValue isEqual:value]) {
    element.accessibilityValue = value;
    NSAccessibilityPostNotification(element, NSAccessibilityValueChangedNotification);
  }
  if ([node[@"valueMin"] isKindOfClass:NSNumber.class]) element.accessibilityMinValue = node[@"valueMin"];
  if ([node[@"valueMax"] isKindOfClass:NSNumber.class]) element.accessibilityMaxValue = node[@"valueMax"];
  if ([node[@"level"] isKindOfClass:NSNumber.class])
    element.accessibilityDisclosureLevel = [node[@"level"] integerValue];
  element.accessibilitySelected = [node[@"selected"] boolValue];
  if ([node[@"expanded"] isKindOfClass:NSNumber.class])
    element.accessibilityExpanded = [node[@"expanded"] boolValue];
  NSMutableArray *children = [NSMutableArray new];
  for (NSDictionary *child in node[@"children"])
    [children addObject:[self elementFor:child root:root parent:element seen:seen changed:changed focused:focused]];
  if (![element.accessibilityChildren isEqualToArray:children]) {
    element.accessibilityChildren = children;
    *changed = YES;
  }
  return element;
}

- (void)applyRoots:(NSArray *)roots {
  NSView *view = _view;
  if (!view || !_action) return;
  _roots = roots.count ? roots : nil;
  NSMutableSet *seen = [NSMutableSet new];
  BOOL changed = NO;
  id focused = nil;
  NSMutableArray *top = [NSMutableArray new];
  for (NSDictionary *root in roots)
    for (NSDictionary *node in root[@"nodes"])
      [top addObject:[self elementFor:node root:[root[@"root"] unsignedLongLongValue] parent:view
                                 seen:seen changed:&changed focused:&focused]];
  // A focused field the tree has not placed yet (no tree published, or a
  // field the tree does not know) still reaches VoiceOver, under the view.
  NSAccessibilityElement *textElement = _text.element;
  if (textElement && focused != textElement) {
    textElement.accessibilityParent = view;
    [top addObject:textElement];
    focused = textElement;
  }
  for (NSString *key in _elements.allKeys)
    if (![seen containsObject:key]) {
      YoreAccessibleElement *gone = _elements[key];
      gone.action = nil;
      gone.accessibilityParent = nil;
      [_elements removeObjectForKey:key];
      NSAccessibilityPostNotification(gone, NSAccessibilityUIElementDestroyedNotification);
      changed = YES;
    }
  if (![view.accessibilityChildren isEqualToArray:top]) {
    view.accessibilityChildren = top;
    changed = YES;
  }
  if (changed) NSAccessibilityPostNotification(view, NSAccessibilityLayoutChangedNotification);
  NSString *focusedKey = focused ? [NSString stringWithFormat:@"%p", focused] : nil;
  if (![focusedKey isEqualToString:_focusedKey] && (focusedKey || _focusedKey)) {
    // The application's focused element is the desktop's: SDL's view cannot
    // say which of its children has the focus, so tell the application.
    NSApp.accessibilityApplicationFocusedUIElement = focused;
    if (focused)
      NSAccessibilityPostNotification(focused, NSAccessibilityFocusedUIElementChangedNotification);
  }
  _focusedKey = focusedKey;
}

- (void)clear {
  [self applyRoots:@[]];
  _roots = nil;
  if (_focusedKey) NSApp.accessibilityApplicationFocusedUIElement = nil;
  _focusedKey = nil;
}

- (void)detach {
  [self setFrame:nil];
  [self clear];
  [_text setPlacement:nil];
  _action = nil;
  _view = nil;
}
@end
