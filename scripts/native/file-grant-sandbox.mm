#import <AppKit/AppKit.h>
#import "file-receive.h"
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static NSString *sourcePath;
static YoreFilePromiseDestination *destination;

@interface ProbeDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(nonatomic, strong) NSWindow *window;
@end

@implementation ProbeDelegate
- (void)applicationDidFinishLaunching:(NSNotification *)note {
  (void)note;
  NSRect frame = NSMakeRect(650, 220, 540, 420);
  self.window = [[NSWindow alloc] initWithContentRect:frame
      styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
      backing:NSBackingStoreBuffered defer:NO];
  self.window.title = @"Yore Sandbox Grant Probe";
  self.window.delegate = self;
  NSView *content = self.window.contentView;
  destination = [[YoreFilePromiseDestination alloc] initWithContent:content
      emit:^(int kind, double x, double y, uint64_t token, NSString *text) {
    if (kind == 13 || kind == 16 || kind == 26)
      printf("EVENT kind=%d x=%.1f y=%.1f token=%llu\n", kind, x, y,
          (unsigned long long)token);
    if (kind == 27 && text) {
      printf("RESULT %s\n", text.UTF8String ?: "null");
      NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
      NSDictionary *result = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
      for (NSString *path in result[@"paths"] ?: @[]) {
        NSData *bytes = [NSData dataWithContentsOfFile:path];
        const unsigned char expected[] = {0, 1, 255, 128, 0};
        BOOL exact = bytes.length == sizeof(expected) &&
            memcmp(bytes.bytes, expected, sizeof(expected)) == 0;
        NSString *name = [path.lastPathComponent precomposedStringWithCanonicalMapping];
        printf("COPIED name=%s size=%lu exact=%d\n", name.UTF8String,
            (unsigned long)bytes.length, exact);
      }
      printf("SOURCE_READABLE_AFTER %d\n", [NSData dataWithContentsOfFile:sourcePath] != nil);
    }
    fflush(stdout);
  }];
  [self.window makeKeyAndOrderFront:nil];
  [NSApp activateIgnoringOtherApps:YES];
  BOOL readableBefore = [NSData dataWithContentsOfFile:sourcePath] != nil;
  printf("SOURCE_READABLE_BEFORE %d\n", readableBefore);
  printf("SANDBOX_READY pid=%d\n", getpid());
  fflush(stdout);
  if (readableBefore) {
    fprintf(stderr, "Fixture source was readable without a Finder grant; choose a source outside the app container.\n");
    exit(3);
  }
}
- (void)windowWillClose:(NSNotification *)note {
  (void)note;
  [destination detach];
  [NSApp terminate:nil];
}
@end

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc != 2) return 2;
    sourcePath = [[NSString alloc] initWithUTF8String:argv[1]];
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    ProbeDelegate *delegate = [[ProbeDelegate alloc] init];
    [NSApp setDelegate:delegate];
    [NSApp run];
    return 0;
  }
}
