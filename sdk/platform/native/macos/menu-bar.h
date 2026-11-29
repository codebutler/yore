#import <AppKit/AppKit.h>

// Private AppKit transport for a many-window app's menu bar: NSApp's main
// menu, built from the description `sdk/platform/native/macos/menu-bar.ts`
// sends (JSON). The app menu (About, Services, Hide, Hide Others, Show All,
// Quit) and the Window menu's Cycle Through Windows are AppKit's own; every
// other item is the app's, and choosing one hands its command id to
// `onCommand`. A key equivalent the menu bar takes is reported to
// `onKeyTaken` (its virtual key code), so the app drops SDL's copy of that
// key: a shortcut runs once, from the menu.
//
// The menus are updated in place while their shape stays the same (labels,
// keys, enabled and checked states change), so what AppKit added to them
// (Writing Tools, AutoFill, Start Dictation and Emoji & Symbols in Edit, the
// window list in Window, the search field in Help) stays. Main thread only.
@interface YoreMenuBar : NSObject <NSMenuItemValidation>
+ (instancetype)shared;
// Called with the command id of the item the user chose.
@property(nonatomic, copy) void (^onCommand)(NSString *command);
// Called with the virtual key code and modifiers of a key-down the menu bar
// took.
@property(nonatomic, copy) void (^onKeyTaken)(unsigned short keyCode, NSEventModifierFlags flags);
// Makes NSApp's main menu the description's. NO with `failure` set when the
// description is unreadable.
- (BOOL)apply:(NSData *)json failure:(NSString **)failure;
// NSApp's main menu as JSON, every item included (AppKit's own too).
- (NSString *)snapshot;
// Chooses the item at `path` (indices from the main menu down) as a click
// would; NO when there is none or it is disabled.
- (BOOL)performItemAtPath:(NSArray<NSNumber *> *)path;
@end

// A Yore chord ("mod+shift+z": modifiers mod, meta, ctrl, alt, shift, then
// a key as `KeyboardEvent.key` names it) as an AppKit key equivalent and
// modifier mask; NO when it names no key AppKit can show.
BOOL YoreKeyEquivalent(NSString *chord, NSString **key, NSEventModifierFlags *mask);
