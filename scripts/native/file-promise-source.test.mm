// Test-only independent AppKit SOURCE of file promises, the way Mail or
// Photos offers a file that does not exist yet. A drag from its window into
// Yore runs the real drag server and NSFilePromiseReceiver. Modes: files
// (a binary and an empty file), folder, failure (the write reports an
// error), cancel (the driver presses Escape). Not physical HID evidence.
#import <AppKit/AppKit.h>
#include <cstdio>
#include <cstdlib>

static NSString *mode;
static int expectedWrites = 0, writes = 0;
static BOOL ended = NO;
static BOOL finishing = NO;
static NSMutableSet<NSString *> *destinationRoots;
static void finishAfterReceive() {
  // NSFilePromiseReceiver can still be opening the staged file after the
  // provider's write callback returns. Wait until Yore has read the batch and
  // removed its staging root before this independent source app exits.
  for (NSString *root in destinationRoots)
    if ([[NSFileManager defaultManager] fileExistsAtPath:root]) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC),
                     dispatch_get_main_queue(), ^{ finishAfterReceive(); });
      return;
    }
  exit(0);
}
static void finishIfDone() {
  if (ended && writes >= expectedWrites && !finishing) {
    finishing = YES;
    fprintf(stdout, "SOURCE_DONE %d\n", writes);
    fflush(stdout);
    finishAfterReceive();
  }
}

@interface Promise : NSObject <NSFilePromiseProviderDelegate>
@property(nonatomic, copy) NSString *name;
@property(nonatomic, strong) NSData *data; // nil: a folder holding "inner.bin"
@end
@implementation Promise
- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)p fileNameForType:(NSString *)type { return self.name; }
- (void)filePromiseProvider:(NSFilePromiseProvider *)p writePromiseToURL:(NSURL *)url
          completionHandler:(void (^)(NSError *))done {
  NSError *error = nil;
  if ([mode isEqual:@"failure"]) {
    error = [NSError errorWithDomain:@"Source" code:1 userInfo:@{NSLocalizedDescriptionKey: @"the source could not write"}];
  } else if (self.data) {
    [self.data writeToURL:url options:NSDataWritingWithoutOverwriting error:&error];
  } else if ([[NSFileManager defaultManager] createDirectoryAtURL:url withIntermediateDirectories:NO attributes:nil error:&error]) {
    unsigned char inner[] = {9, 8, 7};
    [[NSData dataWithBytes:inner length:sizeof(inner)] writeToURL:[url URLByAppendingPathComponent:@"inner.bin"]
        options:NSDataWritingWithoutOverwriting error:&error];
  }
  fprintf(stderr, "SOURCE_WRITE %s %s\n", url.path.UTF8String, error ? error.localizedDescription.UTF8String : "ok");
  done(error);
  dispatch_async(dispatch_get_main_queue(), ^{
    [destinationRoots addObject:url.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent.path];
    writes++;
    finishIfDone();
  });
}
@end

@interface Source : NSView <NSDraggingSource>
@property(nonatomic, strong) NSArray<Promise *> *promises;
@property(nonatomic) BOOL started;
@end
@implementation Source
- (void)drawRect:(NSRect)rect { [[NSColor orangeColor] setFill]; NSRectFill(rect); }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event { fprintf(stderr, "SOURCE_DOWN\n"); }
- (void)mouseDragged:(NSEvent *)event {
  if (self.started) return;
  self.started = YES;
  NSMutableArray *items = [NSMutableArray array];
  NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  for (Promise *promise in self.promises) {
    NSFilePromiseProvider *provider = [[NSFilePromiseProvider alloc]
        initWithFileType:promise.data ? @"public.data" : @"public.folder" delegate:promise];
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:provider];
    [item setDraggingFrame:NSMakeRect(point.x, point.y, 32, 32)
                  contents:[[NSWorkspace sharedWorkspace] iconForFile:@"/nonexistent-promise"]];
    [items addObject:item];
  }
  fprintf(stderr, "SOURCE_DRAG %lu\n", (unsigned long)items.count);
  [self beginDraggingSessionWithItems:items event:event source:self];
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session
    sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return NSDragOperationCopy;
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
  fprintf(stderr, "SOURCE_END operation=%lu\n", (unsigned long)operation);
  ended = YES;
  if (operation == NSDragOperationNone) expectedWrites = 0;
  finishIfDone();
}
@end

int main(int argc, char **argv) { @autoreleasepool {
  mode = [NSString stringWithUTF8String:argv[1]];
  destinationRoots = [NSMutableSet set];
  [NSApplication sharedApplication];
  [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
  Source *source = [[Source alloc] initWithFrame:NSMakeRect(0, 0, 260, 260)];
  Promise *(^promise)(NSString *, NSData *) = ^(NSString *name, NSData *data) {
    Promise *p = [[Promise alloc] init];
    p.name = name;
    p.data = data;
    return p;
  };
  unsigned char binary[] = {0, 255, 17};
  if ([mode isEqual:@"folder"]) source.promises = @[ promise(@"Promised Folder", nil) ];
  else source.promises = @[ promise(@"promised-é.bin", [NSData dataWithBytes:binary length:sizeof(binary)]),
                            promise(@"empty.txt", [NSData data]) ];
  expectedWrites = (int)source.promises.count;
  NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(20, 100, 260, 260)
      styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
  window.releasedWhenClosed = NO;
  window.title = @"Yore promise test source";
  window.contentView = source;
  window.level = NSFloatingWindowLevel;
  [window orderFrontRegardless];
  [NSApp finishLaunching];
  [NSApp activateIgnoringOtherApps:YES];
  [window makeKeyWindow];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    fprintf(stderr, "SOURCE_TIMEOUT ended=%d writes=%d\n", ended, writes);
    exit(3);
  });
  fprintf(stdout, "READY\n");
  fflush(stdout);
  [NSApp run];
  return 0;
}}
