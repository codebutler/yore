// The inbound promise destination without a WindowServer drag: stand-in
// receivers play the drag server's part (write into the destination, then
// call the reader). Includes the production destination, not a copy.
#import "../../sdk/platform/native/skia/file-receive.mm"
#include <cassert>
#import <objc/message.h>
#include <string>
#include <vector>

struct Emitted {
  int kind;
  double x, y;
  uint64_t token;
  std::string text;
};
static std::vector<Emitted> emitted;

/** Promises `files` (name → bytes; NSNull for a folder); `failure` makes
 *  the reader report an error, `escape` lands a file outside the
 *  destination, `raise` throws as AppKit does outside a drag. */
@interface StandIn : NSObject <YorePromisedFiles>
@property(nonatomic, strong) NSArray<NSArray *> *files;
@property(nonatomic, copy) NSString *failure;
@property(nonatomic) BOOL escape;
@property(nonatomic) BOOL raise;
@property(nonatomic) BOOL hold;
@property(nonatomic, copy) void (^resume)(void);
@end
@implementation StandIn
- (NSArray<NSString *> *)fileTypes {
  NSMutableArray *types = [NSMutableArray array];
  for (NSUInteger i = 0; i < self.files.count; i++) [types addObject:@"public.data"];
  return types;
}
- (void)receivePromisedFilesAtDestination:(NSURL *)destination options:(NSDictionary *)options
                           operationQueue:(NSOperationQueue *)queue
                                   reader:(void (^)(NSURL *, NSError *))reader {
  if (self.raise) [NSException raise:NSInternalInconsistencyException format:@"only during a drag"];
  NSArray *files = self.files;
  NSString *failure = self.failure;
  BOOL escape = self.escape;
  void (^deliver)(void) = ^{
    for (NSArray *file in files) {
      NSURL *url = escape ? [[destination URLByDeletingLastPathComponent] URLByAppendingPathComponent:file[0]]
                          : [destination URLByAppendingPathComponent:file[0]];
      if (failure) {
        reader(url, [NSError errorWithDomain:@"StandIn" code:1 userInfo:@{NSLocalizedDescriptionKey: failure}]);
        continue;
      }
      if (file[1] == NSNull.null) {
        [[NSFileManager defaultManager] createDirectoryAtURL:url withIntermediateDirectories:NO attributes:nil error:nil];
        [[NSData dataWithBytes:"x" length:1] writeToURL:[url URLByAppendingPathComponent:@"inner"] atomically:NO];
      } else {
        [file[1] writeToURL:url atomically:NO];
      }
      reader(url, nil);
    }
  };
  if (self.hold) self.resume = ^{ [queue addOperationWithBlock:deliver]; };
  else [queue addOperationWithBlock:deliver];
}
@end

static StandIn *standIn(NSArray *files) {
  StandIn *s = [[StandIn alloc] init];
  s.files = files;
  return s;
}
static void pump(BOOL (^done)(void)) {
  NSDate *until = [NSDate dateWithTimeIntervalSinceNow:5];
  while (!done() && until.timeIntervalSinceNow > 0)
    [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  assert(done());
}
static NSDictionary *result(const Emitted &e) {
  return [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:e.text.data() length:e.text.size()] options:0 error:nil];
}
static NSUInteger count(int kind) {
  NSUInteger n = 0;
  for (auto &e : emitted) n += e.kind == kind;
  return n;
}
/** File URLs decompose names (NFD); the file system finds either form. */
static BOOL same(NSString *a, NSString *b) {
  return [a.precomposedStringWithCanonicalMapping isEqualToString:b.precomposedStringWithCanonicalMapping];
}
static BOOL exists(NSString *path) { return [[NSFileManager defaultManager] fileExistsAtPath:path]; }

/** A drag's sender, enough for the destination's questions. */
@interface FakeDrag : NSObject
@property(nonatomic, strong) NSPasteboard *draggingPasteboard;
@property(nonatomic) NSPoint draggingLocation;
@property(nonatomic) NSDragOperation draggingSourceOperationMask;
@end
@implementation FakeDrag
@end

/** Records any drag incorrectly forwarded to SDL's window. */
@interface RecordingWindow : NSWindow
@property(nonatomic, strong) NSMutableArray<NSString *> *calls;
@end
@implementation RecordingWindow
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)s { [self.calls addObject:@"entered"]; return NSDragOperationCopy; }
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)s { [self.calls addObject:@"updated"]; return NSDragOperationCopy; }
- (void)draggingExited:(id<NSDraggingInfo>)s { [self.calls addObject:@"exited"]; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)s { [self.calls addObject:@"perform"]; return YES; }
@end

@interface Promiser : NSObject <NSFilePromiseProviderDelegate>
@end
@implementation Promiser
- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)p fileNameForType:(NSString *)t { return @"p.bin"; }
- (void)filePromiseProvider:(NSFilePromiseProvider *)p writePromiseToURL:(NSURL *)u completionHandler:(void (^)(NSError *))done { done(nil); }
@end

int main() { @autoreleasepool {
  [NSApplication sharedApplication];
  YoreDropEmit emit = ^(int kind, double x, double y, uint64_t token, NSString *text) {
    emitted.push_back({kind, x, y, token, text ? std::string(text.UTF8String) : std::string()});
  };

  // Placement: above SDL's own view, no click or accessibility target,
  // registered for both file URLs and promises.
  RecordingWindow *window = [[RecordingWindow alloc] initWithContentRect:NSMakeRect(0, 0, 400, 300)
      styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
  window.calls = [NSMutableArray array];
  NSView *sdlView = [[NSView alloc] initWithFrame:window.contentView.bounds];
  [window.contentView addSubview:sdlView];
  YoreFilePromiseDestination *dest = [[YoreFilePromiseDestination alloc] initWithContent:window.contentView emit:emit];
  assert(window.contentView.subviews.lastObject == dest);
  assert(NSEqualRects(dest.frame, window.contentView.bounds));
  assert([dest hitTest:NSMakePoint(10, 10)] == nil);
  assert(!dest.isAccessibilityElement);
  assert([dest.registeredDraggedTypes containsObject:NSPasteboardTypeFileURL]);
  for (NSString *type in NSFilePromiseReceiver.readableDraggedTypes)
    assert([dest.registeredDraggedTypes containsObject:type]);

  // Routing: AppKit chooses a drag's destination with its own drag hit test,
  // not hitTest:, so the view gets both URL and promise drags while clicks
  // pass through. Private AppKit, checked only where it exists.
  if ([NSView instancesRespondToSelector:@selector(_hitTest:dragTypes:)]) {
    auto dragHit = (id (*)(id, SEL, NSPoint *, id))objc_msgSend;
    NSPoint at = NSMakePoint(100, 100);
    assert(dragHit(window.contentView, @selector(_hitTest:dragTypes:), &at,
                   [NSSet setWithArray:NSFilePromiseReceiver.readableDraggedTypes]) == dest);
    at = NSMakePoint(100, 100);
    assert(dragHit(window.contentView, @selector(_hitTest:dragTypes:), &at,
                   [NSSet setWithObject:NSPasteboardTypeFileURL]) == dest);
    printf("ROUTING_CHECKED\n");
  }

  // A URL drop is copied into the host's owned root while the URL is live.
  // A path string passed to Bun after scope release would lose the grant.
  NSString *sourcePath = [NSTemporaryDirectory() stringByAppendingPathComponent:
      [NSString stringWithFormat:@"yore-file-source-%@.bin", NSUUID.UUID.UUIDString]];
  NSData *sourceBytes = [@"path-bytes" dataUsingEncoding:NSUTF8StringEncoding];
  assert([sourceBytes writeToFile:sourcePath atomically:YES]);
  assert([dest receive:@[ [NSURL fileURLWithPath:sourcePath] ] x:10 y:10]);
  pump(^{ return (BOOL)(count(27) == 1); });
  assert(emitted[0].kind == 26 && emitted[1].kind == 27);
  NSDictionary *urlDrop = result(emitted[1]);
  NSString *copiedPath = [urlDrop[@"root"] stringByAppendingPathComponent:
      [@"0" stringByAppendingPathComponent:sourcePath.lastPathComponent]];
  assert(same(urlDrop[@"paths"][0], copiedPath));
  assert([[NSData dataWithContentsOfFile:copiedPath] isEqual:sourceBytes]);
  assert(window.calls.count == 0);
  emitted.clear();

  // A folder URL is copied recursively while the source is available, and
  // the resulting tree remains readable after that source is removed.
  NSString *sourceFolder = [NSTemporaryDirectory() stringByAppendingPathComponent:
      [NSString stringWithFormat:@"yore-file-folder-%@", NSUUID.UUID.UUIDString]];
  assert([[NSFileManager defaultManager] createDirectoryAtPath:sourceFolder
      withIntermediateDirectories:NO attributes:nil error:nil]);
  assert([sourceBytes writeToFile:[sourceFolder stringByAppendingPathComponent:@"inside"] atomically:YES]);
  assert([dest receive:@[ [NSURL fileURLWithPath:sourceFolder isDirectory:YES] ] x:0 y:0]);
  pump(^{ return (BOOL)(count(27) == 1); });
  NSString *copiedFolder = result(emitted[1])[@"paths"][0];
  assert(same(copiedFolder, [result(emitted[1])[@"root"] stringByAppendingPathComponent:
      [@"0" stringByAppendingPathComponent:sourceFolder.lastPathComponent]]));
  [[NSFileManager defaultManager] removeItemAtPath:sourceFolder error:nil];
  assert([[NSData dataWithContentsOfFile:[copiedFolder stringByAppendingPathComponent:@"inside"]]
      isEqual:sourceBytes]);
  emitted.clear();

  // A vanished URL is an error for the whole batch, never a delivered path.
  assert([dest receive:@[ [NSURL fileURLWithPath:sourceFolder isDirectory:YES] ] x:0 y:0]);
  pump(^{ return (BOOL)(count(27) == 1); });
  assert(result(emitted[1])[@"error"] && !result(emitted[1])[@"paths"]);
  emitted.clear();

  // A promise-only drag is the destination's: begin, over, in SDL's
  // top-left window points; leaving releases the hover.
  NSPasteboard *promises = [NSPasteboard pasteboardWithUniqueName];
  [promises clearContents];
  Promiser *promiser = [[Promiser alloc] init];
  [promises writeObjects:@[ [[NSFilePromiseProvider alloc] initWithFileType:@"public.data" delegate:promiser] ]];
  FakeDrag *promiseDrag = [[FakeDrag alloc] init];
  promiseDrag.draggingPasteboard = promises;
  promiseDrag.draggingLocation = NSMakePoint(30, 250);
  promiseDrag.draggingSourceOperationMask = NSDragOperationCopy;
  assert([dest draggingEntered:(id<NSDraggingInfo>)promiseDrag] == NSDragOperationCopy);
  assert(emitted.size() == 2 && emitted[0].kind == 13 && emitted[1].kind == 14);
  assert(emitted[1].x == 30 && emitted[1].y == 50);
  promiseDrag.draggingLocation = NSMakePoint(31, 249);
  [dest draggingUpdated:(id<NSDraggingInfo>)promiseDrag];
  assert(emitted.back().kind == 14 && emitted.back().x == 31 && emitted.back().y == 51);
  [dest draggingExited:(id<NSDraggingInfo>)promiseDrag];
  assert(emitted.back().kind == 16);
  assert(window.calls.count == 0);
  // A drag mixing an existing file with a promise is wholly handled here,
  // so the promised item is not lost to SDL's path-only reading.
  NSPasteboard *mixedBoard = [NSPasteboard pasteboardWithUniqueName];
  [mixedBoard clearContents];
  [mixedBoard writeObjects:@[ [NSURL fileURLWithPath:sourcePath],
                              [[NSFilePromiseProvider alloc] initWithFileType:@"public.data" delegate:promiser] ]];
  FakeDrag *mixedDrag = [[FakeDrag alloc] init];
  mixedDrag.draggingPasteboard = mixedBoard;
  mixedDrag.draggingLocation = NSMakePoint(30, 250);
  mixedDrag.draggingSourceOperationMask = NSDragOperationCopy;
  emitted.clear();
  [dest draggingEntered:(id<NSDraggingInfo>)mixedDrag];
  assert(window.calls.count == 0 && emitted.size() == 2 && emitted[0].kind == 13);
  [dest draggingExited:(id<NSDraggingInfo>)mixedDrag];
  [mixedBoard releaseGlobally];
  // Refused operations are refused, not forwarded.
  promiseDrag.draggingSourceOperationMask = NSDragOperationLink;
  assert([dest draggingEntered:(id<NSDraggingInfo>)promiseDrag] == NSDragOperationNone);
  promiseDrag.draggingSourceOperationMask = NSDragOperationCopy;

  // A receiver raising while starting is an explicit failed drop.
  emitted.clear();
  StandIn *raising = standIn(@[ @[ @"p", [NSData data] ] ]);
  raising.raise = YES;
  assert([dest receive:@[ raising ] x:31 y:51]);
  pump(^{ return (BOOL)(count(27) == 1); });
  assert(emitted[0].kind == 26 && emitted[0].x == 31 && emitted[0].y == 51);
  assert(emitted[1].kind == 27 && emitted[1].token == emitted[0].token);
  NSDictionary *raised = result(emitted[1]);
  assert(raised[@"error"] && !raised[@"paths"]);
  assert(exists(raised[@"root"]));

  // Several receivers, several files each: order kept, bytes exact, a
  // promised folder kept whole, everything under one owned root.
  emitted.clear();
  unsigned char raw[] = {0, 255, 17};
  NSData *binary = [NSData dataWithBytes:raw length:sizeof(raw)];
  NSArray *several = @[ standIn(@[ @[ @"é.bin", binary ] ]),
                        standIn(@[ @[ @"empty", [NSData data] ], @[ @"folder", NSNull.null ] ]) ];
  assert([dest receive:several x:7 y:8]);
  assert(emitted.size() == 1 && emitted[0].kind == 26 && emitted[0].x == 7 && emitted[0].y == 8);
  assert(dest.materializing == 1);
  pump(^{ return (BOOL)(count(27) == 1); });
  NSDictionary *landed = result(emitted[1]);
  NSString *root = landed[@"root"];
  NSArray *expected = @[ [root stringByAppendingPathComponent:@"0/é.bin"],
                         [root stringByAppendingPathComponent:@"1/empty"],
                         [root stringByAppendingPathComponent:@"1/folder"] ];
  assert([landed[@"paths"] count] == expected.count);
  for (NSUInteger i = 0; i < expected.count; i++) assert(same(landed[@"paths"][i], expected[i]));
  assert([[NSData dataWithContentsOfFile:expected[0]] isEqual:binary]);
  assert([NSData dataWithContentsOfFile:expected[1]].length == 0);
  assert(exists([expected[2] stringByAppendingPathComponent:@"inner"]));
  assert(dest.materializing == 0);
  NSDictionary *attributes = [[NSFileManager defaultManager] attributesOfItemAtPath:root error:nil];
  assert(([attributes[NSFilePosixPermissions] unsignedShortValue] & 0077) == 0);

  // An existing file among promises is copied into this batch's root.
  emitted.clear();
  NSString *existing = [root stringByAppendingPathComponent:@"0/é.bin"];
  NSArray *withPath = @[ [NSURL fileURLWithPath:existing], standIn(@[ @[ @"p", binary ] ]) ];
  assert([dest receive:withPath x:0 y:0]);
  pump(^{ return (BOOL)(count(27) == 1); });
  NSDictionary *pathed = result(emitted[1]);
  assert(same(pathed[@"paths"][0], [pathed[@"root"] stringByAppendingPathComponent:@"0/é.bin"]));
  assert([[NSData dataWithContentsOfFile:pathed[@"paths"][0]] isEqual:binary]);
  assert(same(pathed[@"paths"][1], [pathed[@"root"] stringByAppendingPathComponent:@"1/p"]));

  // Only existing files: the asynchronous copy still runs before finishing.
  emitted.clear();
  assert([dest receive:@[ [NSURL fileURLWithPath:existing] ] x:0 y:0]);
  pump(^{ return (BOOL)(count(27) == 1); });
  assert([result(emitted[1])[@"paths"] count] == 1);
  assert(same(result(emitted[1])[@"paths"][0],
      [result(emitted[1])[@"root"] stringByAppendingPathComponent:@"0/é.bin"]));

  // One failed file fails the drop, whatever the others did.
  emitted.clear();
  StandIn *failing = standIn(@[ @[ @"b", binary ] ]);
  failing.failure = @"the source could not write";
  NSArray *mixed = @[ standIn(@[ @[ @"a", binary ] ]), failing ];
  assert([dest receive:mixed x:0 y:0]);
  pump(^{ return (BOOL)(count(27) == 1); });
  NSDictionary *failed = result(emitted[1]);
  assert([failed[@"error"] containsString:@"the source could not write"] && !failed[@"paths"]);

  // A file landing outside its destination is refused.
  emitted.clear();
  StandIn *escaping = standIn(@[ @[ @"outside", binary ] ]);
  escaping.escape = YES;
  assert([dest receive:@[ escaping ] x:0 y:0]);
  pump(^{ return (BOOL)(count(27) == 1); });
  assert([result(emitted[1])[@"error"] containsString:@"outside its destination"]);

  // Nothing to receive: nothing accepted, nothing emitted.
  emitted.clear();
  assert(![dest receive:@[] x:0 y:0]);
  assert(emitted.empty());

  // Detaching while a source still writes: the late reader is ignored and
  // every directory the destination made is gone.
  StandIn *slow = standIn(@[ @[ @"late", binary ] ]);
  slow.hold = YES;
  assert([dest receive:@[ slow ] x:0 y:0]);
  assert(dest.materializing == 1);
  [dest detach];
  assert(dest.superview == nil && dest.registeredDraggedTypes.count == 0);
  assert(!exists(root) && !exists(raised[@"root"]) && !exists(failed[@"root"]));
  emitted.clear();
  slow.resume();
  [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]];
  assert(emitted.empty());
  assert(![dest receive:@[ standIn(@[ @[ @"after", binary ] ]) ] x:0 y:0]);
  [promises releaseGlobally];
  [[NSFileManager defaultManager] removeItemAtPath:sourcePath error:nil];
  printf("FILE_RECEIVE_CLOSED\n");
}}
