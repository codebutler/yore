#import <AppKit/AppKit.h>

// Private AppKit transport for the host's file panels: NSOpenPanel and
// NSSavePanel, shown as a sheet on a window or free-standing, and Move to
// Trash. One panel at a time. AppKit runs on the main thread, so a panel is
// started and then polled; nothing here runs a modal loop.
@interface YoreFilePanels : NSObject
+ (instancetype)shared;
// Starts a panel for a request (the JSON `sdk/platform/native/macos/
// file-panels.ts` builds). `window` nil: a free-standing panel. NO with
// `failure` set when the request is unreadable or a panel is already showing.
- (BOOL)openRequest:(NSData *)json window:(NSWindow *)window;
// Asks the showing panel to close as if the user cancelled it.
- (void)cancel;
// 0 while the panel is showing, 1 once the user picked (`paths`), 2 once
// cancelled, -2 when no panel was started. `finish` frees the slot once its
// outcome has been read.
- (int)state;
- (NSArray<NSString *> *)paths;
- (NSString *)failure;
- (void)finish;
// Moves an item to the Trash; its path there, or nil with `failure` set.
- (NSString *)trash:(NSString *)path failure:(NSString **)failure;
@end
