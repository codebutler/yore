#import "text-accessibility.h"

@interface YoreEditingAccessibilityElement : NSAccessibilityElement
@property(nonatomic, weak) NSView *view;
@property(nonatomic) uint64_t token;
@property(nonatomic) uint64_t revision;
@property(nonatomic, copy) NSString *text;
@property(nonatomic) NSRange selection;
@property(nonatomic, copy) NSArray<NSValue *> *selections;
@property(nonatomic, copy) NSArray<NSValue *> *lines;
@property(nonatomic) BOOL readOnly;
@property(nonatomic) BOOL multiline;
@property(nonatomic) BOOL protectedText;
@property(nonatomic) BOOL composing;
@property(nonatomic, copy) void (^action)(uint64_t, uint64_t, int, NSUInteger, NSUInteger, NSString *);
@property(nonatomic, copy) BOOL (^geometry)(uint64_t, uint64_t, NSRange, NSRect *);
@property(nonatomic, copy) BOOL (^hit)(uint64_t, uint64_t, NSPoint, NSRange *);
@end

@implementation YoreEditingAccessibilityElement
- (NSString *)accessibilityRole { return self.multiline ? NSAccessibilityTextAreaRole : NSAccessibilityTextFieldRole; }
- (NSString *)accessibilitySubrole {
  return self.protectedText ? NSAccessibilitySecureTextFieldSubrole : nil;
}
- (BOOL)isAccessibilityFocused { return self.action != nil; }
- (BOOL)isAccessibilityEnabled { return self.action != nil; }
- (id)accessibilityValue { return self.text; }
- (NSInteger)accessibilityNumberOfCharacters { return self.text.length; }
- (NSRange)accessibilitySelectedTextRange { return self.selection; }
- (NSArray<NSValue *> *)accessibilitySelectedTextRanges {
  return self.selections;
}
- (NSString *)accessibilitySelectedText {
  return [self.text substringWithRange:self.selection];
}
- (void)setAccessibilitySelectedTextRange:(NSRange)range {
  if (!self.action || self.composing || range.location > self.text.length ||
      range.length > self.text.length - range.location) return;
  self.action(self.token, self.revision, 1, range.location, range.length, nil);
}
- (void)setAccessibilitySelectedTextRanges:(NSArray<NSValue *> *)ranges {
  if (!self.action || self.composing || !ranges.count) return;
  NSMutableArray *payload = [NSMutableArray new];
  for (NSValue *value in ranges) {
    if (![value isKindOfClass:NSValue.class] || strcmp(value.objCType, @encode(NSRange)) != 0) return;
    NSRange range = value.rangeValue;
    if (range.location > self.text.length || range.length > self.text.length - range.location) return;
    [payload addObject:@{@"anchor": @(range.location), @"focus": @(NSMaxRange(range))}];
  }
  NSData *data = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  self.action(self.token, self.revision, 3, 0, 0, json);
}
- (void)setAccessibilitySelectedText:(NSString *)text {
  if (!self.action || self.composing || self.readOnly || !text) return;
  self.action(self.token, self.revision, 2, self.selection.location, self.selection.length, text);
}
- (BOOL)isAccessibilitySelectorAllowed:(SEL)selector {
  if (selector == @selector(accessibilityRangeForPosition:)) return self.action != nil && self.lines != nil && self.hit != nil;
  if (selector == @selector(accessibilityFrameForRange:)) return self.action != nil && self.lines != nil && self.geometry != nil;
  if (selector == @selector(accessibilityLineForIndex:) || selector == @selector(accessibilityRangeForLine:) || selector == @selector(accessibilityInsertionPointLineNumber))
    return self.action != nil && self.lines != nil;
  if (selector == @selector(setAccessibilitySelectedTextRange:) || selector == @selector(setAccessibilitySelectedTextRanges:))
    return self.action != nil && !self.composing;
  if (selector == @selector(setAccessibilitySelectedText:))
    return self.action != nil && !self.composing && !self.readOnly;
  // The shared owner does not yet admit these independent AX setters.
  if (selector == @selector(setAccessibilityValue:)) return NO;
  return [super isAccessibilitySelectorAllowed:selector];
}
- (NSString *)accessibilityStringForRange:(NSRange)range {
  if (range.location > self.text.length || range.length > self.text.length - range.location)
    return nil;
  return [self.text substringWithRange:range];
}
- (NSRange)accessibilityRangeForIndex:(NSInteger)index {
  if (index < 0 || (NSUInteger)index >= self.text.length) return NSMakeRange(NSNotFound, 0);
  return [self.text rangeOfComposedCharacterSequenceAtIndex:(NSUInteger)index];
}
- (NSInteger)accessibilityLineForIndex:(NSInteger)index {
  if (!self.lines || index < 0 || (NSUInteger)index > self.text.length) return NSNotFound;
  NSUInteger low = 0, high = self.lines.count;
  while (low < high) {
    NSUInteger middle = low + (high - low) / 2;
    if (self.lines[middle].rangeValue.location <= (NSUInteger)index) low = middle + 1;
    else high = middle;
  }
  return low ? low - 1 : NSNotFound;
}
- (NSRange)accessibilityRangeForLine:(NSInteger)line {
  if (line < 0 || (NSUInteger)line >= self.lines.count) return NSMakeRange(NSNotFound, 0);
  return self.lines[(NSUInteger)line].rangeValue;
}
- (NSInteger)accessibilityInsertionPointLineNumber {
  return [self accessibilityLineForIndex:self.selection.location];
}
- (NSRect)accessibilityFrameForRange:(NSRange)range {
  if (!NSThread.isMainThread || !self.action || !self.lines || !self.geometry || range.location > self.text.length || range.length > self.text.length - range.location) return NSZeroRect;
  NSRect frame = NSZeroRect;
  return self.geometry(self.token, self.revision, range, &frame) ? frame : NSZeroRect;
}
- (NSRange)accessibilityRangeForPosition:(NSPoint)point {
  NSRange range = NSMakeRange(NSNotFound, 0);
  if (!NSThread.isMainThread || !self.action || !self.lines || !self.hit) return range;
  if (!self.hit(self.token, self.revision, point, &range) || range.location > self.text.length || range.length > self.text.length - range.location) return NSMakeRange(NSNotFound, 0);
  return range;
}
@end

@implementation YoreTextAccessibilityPeer {
  __weak NSView *_view;
  YoreEditingAccessibilityElement *_element;
  void (^_action)(uint64_t, uint64_t, int, NSUInteger, NSUInteger, NSString *);
  BOOL (^_geometry)(uint64_t, uint64_t, NSRange, NSRect *);
  BOOL (^_hit)(uint64_t, uint64_t, NSPoint, NSRange *);
  void (^_placement)(void);
}
- (NSAccessibilityElement *)element { return _element; }
- (void)setPlacement:(void (^)(void))placement { _placement = [placement copy]; }
- (instancetype)initWithView:(NSView *)view
                     action:(void (^)(uint64_t, uint64_t, int, NSUInteger, NSUInteger, NSString *))action {
  self = [super init];
  if (self) { _view = view; _action = [action copy]; }
  return self;
}
- (void)updateToken:(uint64_t)token revision:(uint64_t)revision label:(NSString *)label text:(NSString *)text
         selection:(NSRange)selection selections:(NSArray<NSValue *> *)selections lines:(NSArray<NSValue *> *)lines frame:(NSRect)frame multiline:(BOOL)multiline readOnly:(BOOL)readOnly
         protected:(BOOL)protectedText composing:(BOOL)composing {
  if (!_view || !_action) return;
  BOOL changedFocus = !_element || _element.token != token;
  if (changedFocus) {
    [self clear];
    _element = [YoreEditingAccessibilityElement new];
    _element.view = _view;
    _element.accessibilityParent = _view;
    _element.token = token;
    _element.action = _action;
    _element.geometry = _geometry;
    _element.hit = _hit;
  }
  BOOL changedText = ![_element.text isEqualToString:text];
  BOOL changedSelection = !NSEqualRanges(_element.selection, selection) || ![_element.selections isEqualToArray:selections];
  _element.revision = revision;
  _element.text = text;
  _element.selection = selection;
  _element.selections = selections;
  _element.lines = lines;
  _element.accessibilityLabel = label;
  _element.accessibilityFrame = frame;
  _element.multiline = multiline;
  _element.readOnly = readOnly;
  _element.protectedText = protectedText;
  _element.composing = composing;
  if (changedFocus) {
    if (_placement) {
      _placement();
    } else {
      NSMutableArray *children = [NSMutableArray arrayWithArray:_view.accessibilityChildren ?: @[]];
      [children addObject:_element];
      _view.accessibilityChildren = children;
    }
    NSAccessibilityPostNotification(_element, NSAccessibilityFocusedUIElementChangedNotification);
  }
  if (changedText) NSAccessibilityPostNotification(_element, NSAccessibilityValueChangedNotification);
  if (changedSelection) NSAccessibilityPostNotification(_element, NSAccessibilitySelectedTextChangedNotification);
}
- (void)clear {
  if (!_element) return;
  _element.action = nil;
  _element.geometry = nil;
  _element.hit = nil;
  if (!_placement) {
    NSMutableArray *children = [NSMutableArray arrayWithArray:_view.accessibilityChildren ?: @[]];
    [children removeObjectIdenticalTo:_element];
    _view.accessibilityChildren = children;
  }
  _element.accessibilityParent = nil;
  _element.text = @"";
  _element.selection = NSMakeRange(0, 0);
  _element.selections = @[];
  _element.lines = nil;
  _element = nil;
  if (_placement) _placement();
}
- (void)setGeometry:(BOOL (^)(uint64_t, uint64_t, NSRange, NSRect *))geometry {
  _geometry = [geometry copy];
  _element.geometry = _geometry;
}
- (void)detach {
  [self clear];
  _placement = nil;
  _action = nil;
  _geometry = nil;
  _hit = nil;
  _view = nil;
}
- (void)setHit:(BOOL (^)(uint64_t, uint64_t, NSPoint, NSRange *))hit {
  _hit = [hit copy];
  _element.hit = _hit;
}
@end
