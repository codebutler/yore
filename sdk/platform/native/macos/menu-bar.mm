#import "menu-bar.h"

// An item of the app's (not AppKit's): what it runs and whether it may.
enum : int { kLeaf = 0, kSeparator = 1, kSubmenu = 2, kCycle = 3 };
@interface YoreMenuEntry : NSObject
@property(nonatomic) int kind;
@property(nonatomic, copy) NSString *command;
@property(nonatomic) BOOL enabled;
@end
@implementation YoreMenuEntry
@end

// The main menu: it reports each key-down one of its items took.
@interface YoreMenuBarMenu : NSMenu
@end
@implementation YoreMenuBarMenu
- (BOOL)performKeyEquivalent:(NSEvent *)event {
  const BOOL taken = [super performKeyEquivalent:event];
  if (taken && event.type == NSEventTypeKeyDown) {
    void (^report)(unsigned short, NSEventModifierFlags) = YoreMenuBar.shared.onKeyTaken;
    if (report) report(event.keyCode, event.modifierFlags);
  }
  return taken;
}
@end

static NSString *stringField(NSDictionary *object, NSString *key) {
  id value = object[key];
  return [value isKindOfClass:NSString.class] ? value : nil;
}
static NSArray *arrayField(NSDictionary *object, NSString *key) {
  id value = object[key];
  return [value isKindOfClass:NSArray.class] ? value : nil;
}
static BOOL boolField(NSDictionary *object, NSString *key) {
  id value = object[key];
  return [value isKindOfClass:NSNumber.class] && [value boolValue];
}
static YoreMenuEntry *entryOf(NSMenuItem *item) {
  id entry = item.representedObject;
  return [entry isKindOfClass:YoreMenuEntry.class] ? entry : nil;
}
static int kindOf(NSDictionary *item) {
  if (boolField(item, @"cycle")) return kCycle;
  if (boolField(item, @"separator")) return kSeparator;
  return arrayField(item, @"children") ? kSubmenu : kLeaf;
}

BOOL YoreKeyEquivalent(NSString *chord, NSString **key, NSEventModifierFlags *mask) {
  NSString *lower = chord.lowercaseString;
  // A trailing "++" is the modifiers and then the plus key itself.
  const BOOL plusKey = lower.length > 2 && [lower hasSuffix:@"++"];
  NSMutableArray<NSString *> *parts =
      [[(plusKey ? [lower substringToIndex:lower.length - 2] : lower)
          componentsSeparatedByString:@"+"] mutableCopy];
  if (plusKey) [parts addObject:@"+"];
  NSEventModifierFlags flags = 0;
  NSString *name = parts.lastObject;
  if (parts.count > 1) {
    for (NSUInteger i = 0; i + 1 < parts.count; i++) {
      NSString *part = parts[i];
      if ([part isEqual:@"mod"] || [part isEqual:@"meta"]) flags |= NSEventModifierFlagCommand;
      else if ([part isEqual:@"ctrl"]) flags |= NSEventModifierFlagControl;
      else if ([part isEqual:@"alt"]) flags |= NSEventModifierFlagOption;
      else if ([part isEqual:@"shift"]) flags |= NSEventModifierFlagShift;
      else {
        // Not a modifier: the whole chord is a literal key.
        name = lower;
        flags = 0;
        break;
      }
    }
  }
  if (!name.length) name = @"+";
  static NSDictionary<NSString *, NSNumber *> *named = @{
    @"arrowup" : @(NSUpArrowFunctionKey),
    @"arrowdown" : @(NSDownArrowFunctionKey),
    @"arrowleft" : @(NSLeftArrowFunctionKey),
    @"arrowright" : @(NSRightArrowFunctionKey),
    @"enter" : @('\r'),
    @"escape" : @(0x1b),
    @"backspace" : @(NSBackspaceCharacter),
    @"delete" : @(NSDeleteFunctionKey),
    @"tab" : @('\t'),
    @"space" : @(' '),
    @"home" : @(NSHomeFunctionKey),
    @"end" : @(NSEndFunctionKey),
    @"pageup" : @(NSPageUpFunctionKey),
    @"pagedown" : @(NSPageDownFunctionKey),
    @"insert" : @(NSInsertFunctionKey),
  };
  unichar character = 0;
  if (NSNumber *code = named[name]) character = unichar(code.unsignedIntValue);
  else if (name.length == 1) character = [name characterAtIndex:0];
  else if (name.length >= 2 && [name characterAtIndex:0] == 'f') {
    const NSInteger n = [name substringFromIndex:1].integerValue;
    if (n >= 1 && n <= 24 && [[NSString stringWithFormat:@"f%ld", long(n)] isEqual:name])
      character = unichar(NSF1FunctionKey + n - 1);
  }
  if (!character) return NO;
  *key = [NSString stringWithCharacters:&character length:1];
  *mask = flags;
  return YES;
}

@implementation YoreMenuBar {
  YoreMenuBarMenu *_bar;
  NSMenuItem *_appItem;
  // The top-level items by title: a menu keeps its NSMenu (and what AppKit
  // added to it) while it stays in the description.
  NSMutableDictionary<NSString *, NSMenuItem *> *_tops;
}

+ (instancetype)shared {
  static YoreMenuBar *shared = nil;
  if (!shared) shared = [YoreMenuBar new];
  return shared;
}

- (instancetype)init {
  if ((self = [super init])) {
    _bar = [[YoreMenuBarMenu alloc] initWithTitle:@"Main Menu"];
    _tops = [NSMutableDictionary dictionary];
  }
  return self;
}

// The app menu, AppKit's: its items act on the application itself.
- (void)updateAppMenu:(NSString *)label {
  if (!label.length) label = NSRunningApplication.currentApplication.localizedName ?: @"";
  if (!_appItem) {
    _appItem = [[NSMenuItem alloc] initWithTitle:label action:nil keyEquivalent:@""];
    NSMenu *menu = [[NSMenu alloc] initWithTitle:label];
    _appItem.submenu = menu;
    [menu addItemWithTitle:@"" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [menu addItem:NSMenuItem.separatorItem];
    NSMenuItem *services = [menu addItemWithTitle:@"Services" action:nil keyEquivalent:@""];
    services.submenu = [[NSMenu alloc] initWithTitle:@"Services"];
    NSApp.servicesMenu = services.submenu;
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:@"" action:@selector(hide:) keyEquivalent:@"h"];
    NSMenuItem *others = [menu addItemWithTitle:@"Hide Others"
                                         action:@selector(hideOtherApplications:)
                                  keyEquivalent:@"h"];
    others.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [menu addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:@"" action:@selector(terminate:) keyEquivalent:@"q"];
  }
  _appItem.title = label;
  NSMenu *menu = _appItem.submenu;
  menu.title = label;
  [menu itemAtIndex:0].title = [NSString stringWithFormat:@"About %@", label];
  [menu itemAtIndex:4].title = [NSString stringWithFormat:@"Hide %@", label];
  [menu itemAtIndex:8].title = [NSString stringWithFormat:@"Quit %@", label];
}

// Whether `items` has the shape of the app's items in `menu`: the same
// kinds in the same order, submenus alike all the way down.
- (BOOL)items:(NSArray *)items matchMenu:(NSMenu *)menu {
  NSUInteger ours = 0;
  while (ours < menu.numberOfItems && entryOf([menu itemAtIndex:ours])) ours++;
  if (ours != items.count) return NO;
  for (NSUInteger i = 0; i < items.count; i++) {
    NSDictionary *item = items[i];
    if (![item isKindOfClass:NSDictionary.class]) return NO;
    NSMenuItem *native = [menu itemAtIndex:i];
    const int kind = kindOf(item);
    if (entryOf(native).kind != kind) return NO;
    if (kind == kSubmenu && ![self items:arrayField(item, @"children") matchMenu:native.submenu])
      return NO;
  }
  return YES;
}

// Brings an item of the app's in step with its description.
- (void)update:(NSMenuItem *)native from:(NSDictionary *)item {
  YoreMenuEntry *entry = entryOf(native);
  const int kind = entry.kind;
  if (kind == kSeparator) return;
  entry.enabled = kind == kCycle || boolField(item, @"enabled");
  entry.command = stringField(item, @"id");
  NSString *label = kind == kCycle ? @"Cycle Through Windows" : (stringField(item, @"label") ?: @"");
  if (![native.title isEqual:label]) native.title = label;
  NSString *key = @"";
  NSEventModifierFlags mask = NSEventModifierFlagCommand;
  NSString *chord = kind == kCycle ? @"mod+`" : stringField(item, @"shortcut");
  if (kind != kSubmenu && chord && !YoreKeyEquivalent(chord, &key, &mask)) {
    key = @"";
    mask = NSEventModifierFlagCommand;
  }
  if (![native.keyEquivalent isEqual:key]) native.keyEquivalent = key;
  if (native.keyEquivalentModifierMask != mask) native.keyEquivalentModifierMask = mask;
  id checked = item[@"checked"];
  native.state = [checked isKindOfClass:NSNumber.class] && [checked boolValue]
                     ? NSControlStateValueOn
                     : NSControlStateValueOff;
  // A submenu's own item has no validation (AppKit leaves it enabled).
  if (kind == kSubmenu) {
    native.enabled = entry.enabled;
    native.submenu.title = label;
    [self sync:arrayField(item, @"children") into:native.submenu];
  }
}

- (NSMenuItem *)make:(NSDictionary *)item {
  YoreMenuEntry *entry = [YoreMenuEntry new];
  entry.kind = kindOf(item);
  NSMenuItem *native = entry.kind == kSeparator ? NSMenuItem.separatorItem : [NSMenuItem new];
  native.representedObject = entry;
  if (entry.kind == kLeaf || entry.kind == kCycle) {
    native.target = self;
    native.action = entry.kind == kCycle ? @selector(cycleWindows:) : @selector(choose:);
  } else if (entry.kind == kSubmenu) {
    native.submenu = [[NSMenu alloc] initWithTitle:@""];
  }
  [self update:native from:item];
  return native;
}

// Makes the app's items at the top of `menu` the description's, leaving
// what AppKit added after them alone.
- (void)sync:(NSArray *)items into:(NSMenu *)menu {
  if (!items) items = @[];
  if ([self items:items matchMenu:menu]) {
    for (NSUInteger i = 0; i < items.count; i++)
      [self update:[menu itemAtIndex:i] from:items[i]];
    return;
  }
  while (menu.numberOfItems && entryOf([menu itemAtIndex:0])) [menu removeItemAtIndex:0];
  NSInteger at = 0;
  for (id item in items)
    if ([item isKindOfClass:NSDictionary.class]) [menu insertItem:[self make:item] atIndex:at++];
}

- (BOOL)apply:(NSData *)json failure:(NSString **)failure {
  NSError *error = nil;
  id parsed = [NSJSONSerialization JSONObjectWithData:json options:0 error:&error];
  if (![parsed isKindOfClass:NSDictionary.class]) {
    *failure = error.localizedDescription ?: @"menu bar description is not an object";
    return NO;
  }
  NSArray *menus = arrayField(parsed, @"menus");
  if (!menus) {
    *failure = @"menu bar description has no menus";
    return NO;
  }
  // Tabbed windows would add Show Tab Bar rows Yore's window system never
  // sees.
  NSWindow.allowsAutomaticWindowTabbing = NO;
  [self updateAppMenu:stringField(parsed, @"appLabel")];
  NSMutableArray<NSMenuItem *> *wanted = [NSMutableArray arrayWithObject:_appItem];
  NSMenu *windowsMenu = nil;
  NSMenu *helpMenu = nil;
  for (id menu in menus) {
    if (![menu isKindOfClass:NSDictionary.class]) continue;
    NSString *title = stringField(menu, @"title");
    if (!title.length) continue;
    NSMenuItem *top = _tops[title];
    if (!top) {
      // The top item carries the title too: AppKit finds the Edit menu by
      // it, to add Start Dictation and Emoji & Symbols.
      top = [[NSMenuItem alloc] initWithTitle:title action:nil keyEquivalent:@""];
      top.submenu = [[NSMenu alloc] initWithTitle:title];
      _tops[title] = top;
    }
    NSString *role = stringField(menu, @"role");
    NSArray *items = arrayField(menu, @"items") ?: @[];
    if ([role isEqual:@"window"]) {
      windowsMenu = top.submenu;
      NSMutableArray *withCycle = [items mutableCopy];
      if (items.count) [withCycle addObject:@{@"separator" : @YES}];
      [withCycle addObject:@{@"cycle" : @YES}];
      items = withCycle;
    } else if ([role isEqual:@"help"]) {
      helpMenu = top.submenu;
    }
    [self sync:items into:top.submenu];
    [wanted addObject:top];
  }
  for (NSString *title in [_tops allKeys])
    if (![wanted containsObject:_tops[title]]) [_tops removeObjectForKey:title];
  if (![_bar.itemArray isEqualToArray:wanted]) {
    [_bar removeAllItems];
    for (NSMenuItem *top in wanted) [_bar addItem:top];
  }
  if (NSApp.mainMenu != _bar) NSApp.mainMenu = _bar;
  if (windowsMenu && NSApp.windowsMenu != windowsMenu) NSApp.windowsMenu = windowsMenu;
  if (helpMenu && NSApp.helpMenu != helpMenu) NSApp.helpMenu = helpMenu;
  return YES;
}

- (void)choose:(NSMenuItem *)sender {
  YoreMenuEntry *entry = entryOf(sender);
  if (entry.command.length && entry.enabled && self.onCommand) self.onCommand(entry.command);
}

// The windows ⌘` moves between: the app's own visible windows, not the
// popups and tool windows that belong to one of them.
static NSArray<NSWindow *> *cycleCandidates() {
  NSMutableArray<NSWindow *> *windows = [NSMutableArray array];
  for (NSWindow *window in NSApp.orderedWindows)
    if (window.isVisible && !window.isMiniaturized && !window.parentWindow &&
        window.canBecomeKeyWindow)
      [windows addObject:window];
  return windows;
}

// Brings the backmost window to the front, so each ⌘` reaches the next
// until every window has had its turn.
- (void)cycleWindows:(NSMenuItem *)sender {
  NSArray<NSWindow *> *windows = cycleCandidates();
  if (windows.count < 2) return;
  [windows.lastObject makeKeyAndOrderFront:nil];
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
  YoreMenuEntry *entry = entryOf(item);
  if (!entry) return YES;
  if (entry.kind == kCycle) return cycleCandidates().count > 1;
  return entry.enabled;
}

static NSArray<NSString *> *modifierNames(NSEventModifierFlags mask) {
  NSMutableArray *names = [NSMutableArray array];
  if (mask & NSEventModifierFlagControl) [names addObject:@"ctrl"];
  if (mask & NSEventModifierFlagOption) [names addObject:@"alt"];
  if (mask & NSEventModifierFlagShift) [names addObject:@"shift"];
  if (mask & NSEventModifierFlagCommand) [names addObject:@"cmd"];
  if (mask & NSEventModifierFlagFunction) [names addObject:@"fn"];
  return names;
}

static NSArray *describe(NSMenu *menu) {
  NSMutableArray *items = [NSMutableArray array];
  for (NSMenuItem *item in menu.itemArray) {
    if (item.isSeparatorItem) {
      [items addObject:@{@"separator" : @YES, @"own" : @(entryOf(item) != nil)}];
      continue;
    }
    YoreMenuEntry *entry = entryOf(item);
    NSMutableDictionary *out = [@{
      @"title" : item.title ?: @"",
      @"key" : item.keyEquivalent ?: @"",
      @"modifiers" : item.keyEquivalent.length ? modifierNames(item.keyEquivalentModifierMask) : @[],
      @"enabled" : @(entry ? (entry.kind == kCycle || entry.enabled) : item.isEnabled),
      @"checked" : @(item.state == NSControlStateValueOn),
      @"action" : item.action ? NSStringFromSelector(item.action) : @"",
      @"own" : @(entry != nil),
      @"alternate" : @(item.isAlternate),
      @"hidden" : @(item.isHidden),
    } mutableCopy];
    if (entry.command) out[@"command"] = entry.command;
    if (item.submenu) out[@"items"] = describe(item.submenu);
    [items addObject:out];
  }
  return items;
}

- (NSString *)snapshot {
  NSMenu *main = NSApp.mainMenu;
  NSDictionary *out = @{
    @"menus" : main ? describe(main) : @[],
    @"windowsMenu" : NSApp.windowsMenu.title ?: [NSNull null],
    @"helpMenu" : NSApp.helpMenu.title ?: [NSNull null],
    @"services" : @(NSApp.servicesMenu != nil),
  };
  NSData *data = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
  return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{}";
}

- (BOOL)performItemAtPath:(NSArray<NSNumber *> *)path {
  NSMenu *menu = NSApp.mainMenu;
  for (NSUInteger i = 0; i < path.count; i++) {
    if (![path[i] isKindOfClass:NSNumber.class]) return NO;
    const NSInteger index = path[i].integerValue;
    if (!menu || index < 0 || index >= menu.numberOfItems) return NO;
    if (i + 1 == path.count) {
      NSMenuItem *item = [menu itemAtIndex:index];
      [menu update];
      if (!item.isEnabled || item.submenu) return NO;
      [menu performActionForItemAtIndex:index];
      return YES;
    }
    menu = [menu itemAtIndex:index].submenu;
  }
  return NO;
}

@end
