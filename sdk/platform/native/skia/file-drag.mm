#import "file-drag.h"
#include <cstdio>
#include <cstdlib>
#include <sys/stat.h>
#include <errno.h>

static bool traceDrag() { return std::getenv("YORE_NATIVE_FILE_DRAG_TRACE") != nullptr; }

static NSError *exportError(NSString *message) {
  return [NSError errorWithDomain:@"YoreFileExport" code:1
      userInfo:@{NSLocalizedDescriptionKey: message}];
}
static BOOL validName(NSString *name) {
  if (![name isKindOfClass:[NSString class]] || !name.length || [name isEqual:@"."] || [name isEqual:@".."]) return NO;
  for (NSUInteger index = 0; index < name.length; index++) {
    unichar c = [name characterAtIndex:index];
    if (c == '/' || c == ':' || c == '\\' || c == 0) return NO;
  }
  return YES;
}
// Validate and deep-copy before admitting a drag. No promise borrows a mutable
// caller tree, and every directory has one unambiguous set of child names.
static NSArray *snapshotEntries(NSArray *entries, unsigned depth = 0) {
  if (![entries isKindOfClass:[NSArray class]] || depth >= 256) return nil;
  NSMutableArray *result = [NSMutableArray array];
  NSMutableSet *names = [NSMutableSet set];
  for (NSDictionary *entry in entries) {
    if (![entry isKindOfClass:[NSDictionary class]]) return nil;
    NSString *name = entry[@"name"];
    if (!validName(name) || [names containsObject:name]) return nil;
    [names addObject:name];
    if (entry[@"children"]) {
      if (entry[@"data"]) return nil;
      NSArray *children = snapshotEntries(entry[@"children"], depth + 1);
      if (!children) return nil;
      [result addObject:@{@"name": [name copy], @"children": children}];
    } else {
      if (![entry[@"data"] isKindOfClass:[NSData class]]) return nil;
      [result addObject:@{@"name": [name copy], @"data": [entry[@"data"] copy]}];
    }
  }
  return [result copy];
}
static BOOL writeEntry(NSDictionary *entry, NSURL *url, NSError **error) {
  if (!entry[@"children"])
    return [entry[@"data"] writeToURL:url options:NSDataWritingWithoutOverwriting error:error];
  if (mkdir(url.fileSystemRepresentation, 0700) != 0) {
    *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:errno userInfo:nil];
    return NO;
  }
  for (NSDictionary *child in entry[@"children"])
    if (!writeEntry(child, [url URLByAppendingPathComponent:child[@"name"]], error)) return NO;
  return YES;
}
static BOOL writeDirectory(NSDictionary *entry, NSURL *url, NSError **error) {
  // Build privately beside the destination, then publish without replacing an
  // existing file/directory. Empty directories are explicit tree nodes.
  NSURL *stage = [[url URLByDeletingLastPathComponent] URLByAppendingPathComponent:
      [@".yore-export-" stringByAppendingString:NSUUID.UUID.UUIDString] isDirectory:YES];
  // Own the staging root before recursive construction so a failed mkdir can
  // never authorize deleting somebody else's directory.
  if (mkdir(stage.fileSystemRepresentation, 0700) != 0) {
    *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:errno userInfo:nil];
    return NO;
  }
  BOOL written = YES;
  @try {
    for (NSDictionary *child in entry[@"children"]) {
      if (!writeEntry(child, [stage URLByAppendingPathComponent:child[@"name"]], error)) {
        written = NO;
        break;
      }
    }
    if (written && renamex_np(stage.fileSystemRepresentation, url.fileSystemRepresentation, RENAME_EXCL) == 0) return YES;
    if (written) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:errno userInfo:nil];
  } @catch (NSException *exception) {
    *error = exportError(exception.reason ?: exception.name);
  }
  NSError *cleanup = nil;
  if (![[NSFileManager defaultManager] removeItemAtURL:stage error:&cleanup])
    *error = exportError([NSString stringWithFormat:@"%@; staging cleanup failed: %@", (*error).localizedDescription, cleanup.localizedDescription]);
  return NO;
}

// One immutable snapshot per OS promise. The provider retains this delegate
// through userInfo, so a late callback never reads a subsequent drag's bytes.
@interface YoreFilePromise : NSObject <NSFilePromiseProviderDelegate>
@property(nonatomic, readonly) NSDictionary *entry;
@property(nonatomic, readonly) NSData *bytes;
@property(nonatomic, readonly) NSString *name;
@property(nonatomic, readonly) NSOperationQueue *queue;
@property(atomic) BOOL writeEnded;
@property(atomic, copy) NSString *failure;
- (instancetype)initWithName:(NSString *)name data:(NSData *)data;
- (instancetype)initWithEntry:(NSDictionary *)entry;
- (void)retire;
- (BOOL)writing;
@end

@implementation YoreFilePromise {
  BOOL _writeStarted;
  BOOL _retired;
}
- (instancetype)initWithName:(NSString *)name data:(NSData *)data {
  return [self initWithEntry:@{@"name": name, @"data": data}];
}
- (instancetype)initWithEntry:(NSDictionary *)entry {
  NSArray *snapshot = snapshotEntries(@[entry]);
  if (!snapshot) return nil;
  if ((self = [super init])) {
    _entry = snapshot[0];
    _name = _entry[@"name"];
    _bytes = _entry[@"data"];
    _queue = [[NSOperationQueue alloc] init];
    _queue.maxConcurrentOperationCount = 1;
  }
  return self;
}
- (void)retire { @synchronized(self) { _retired = YES; } }
- (BOOL)writing { @synchronized(self) { return _writeStarted && !self.writeEnded; } }
- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)provider fileNameForType:(NSString *)type {
  return self.name;
}
- (NSOperationQueue *)operationQueueForFilePromiseProvider:(NSFilePromiseProvider *)provider {
  return self.queue;
}
- (void)filePromiseProvider:(NSFilePromiseProvider *)provider writePromiseToURL:(NSURL *)url
    completionHandler:(void (^)(NSError *))completionHandler {
  BOOL admitted;
  @synchronized(self) {
    admitted = !_retired && !_writeStarted;
    if (admitted) _writeStarted = YES;
  }
  if (!admitted) {
    completionHandler([NSError errorWithDomain:@"YoreFileExport" code:2
        userInfo:@{NSLocalizedDescriptionKey: @"File promise is retired or already consumed"}]);
    return;
  }
  NSError *error = nil;
  if (traceDrag()) std::fprintf(stderr, "[native-file-drag] write %s bytes=%lu\n", url.path.UTF8String, (unsigned long)self.bytes.length);
  @try {
    if (self.entry[@"children"]) writeDirectory(self.entry, url, &error);
    else writeEntry(self.entry, url, &error);
  } @catch (NSException *exception) {
    error = [NSError errorWithDomain:@"YoreFileExport" code:1
        userInfo:@{NSLocalizedDescriptionKey: exception.reason ?: exception.name}];
  }
  if (error) self.failure = error.localizedDescription;
  completionHandler(error);
  self.writeEnded = YES;
}
@end

@interface YoreFileDragPeer ()
@property(nonatomic, weak) NSView *view;
@property(nonatomic, strong) id mouseMonitor;
@property(nonatomic, strong) NSEvent *mouseEvent;
@property(nonatomic) BOOL dragEnded;
@property(nonatomic) BOOL expectsWrite;
@property(nonatomic, strong) NSArray<YoreFilePromise *> *promises;
@end

@implementation YoreFileDragPeer
- (instancetype)initWithView:(NSView *)view {
  if ((self = [super init])) {
    _view = view;
    _dragEnded = YES;
    __weak YoreFileDragPeer *weakSelf = self;
    _mouseMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:
        (NSEventMaskLeftMouseDown | NSEventMaskLeftMouseDragged)
        handler:^NSEvent *(NSEvent *event) {
          YoreFileDragPeer *owner = weakSelf;
          if (owner && event.window == owner.view.window) owner.mouseEvent = event;
          return event;
        }];
  }
  return self;
}
- (BOOL)pending {
  if (!self.dragEnded) return YES;
  for (YoreFilePromise *promise in self.promises)
    if (promise.writing || (self.expectsWrite && !promise.writeEnded)) return YES;
  return NO;
}
- (NSString *)failure {
  NSMutableArray *failures = [NSMutableArray array];
  for (YoreFilePromise *promise in self.promises)
    if (promise.failure) [failures addObject:[NSString stringWithFormat:@"%@: %@", promise.name, promise.failure]];
  return failures.count ? [failures componentsJoinedByString:@"; "] : nil;
}
- (BOOL)beginFile:(NSString *)name data:(NSData *)data {
  return [self beginFiles:@[name] data:@[data]];
}
- (BOOL)beginFiles:(NSArray<NSString *> *)names data:(NSArray<NSData *> *)data {
  if (names.count != data.count) return NO;
  NSMutableArray *entries = [NSMutableArray array];
  for (NSUInteger index = 0; index < names.count; index++)
    [entries addObject:@{@"name": names[index], @"data": data[index]}];
  return [self beginEntries:entries];
}
- (BOOL)beginEntries:(NSArray<NSDictionary *> *)entries {
  NSArray *snapshot = snapshotEntries(entries);
  if ([self pending] || !self.mouseEvent || !self.view.window || !snapshot.count) return NO;
  for (YoreFilePromise *promise in self.promises) [promise retire];
  NSMutableArray *promises = [NSMutableArray array];
  NSMutableArray *items = [NSMutableArray array];
  NSPoint point = [self.view convertPoint:self.mouseEvent.locationInWindow fromView:nil];
  NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:@"/nonexistent-yore-export"];
  for (NSUInteger index = 0; index < snapshot.count; index++) {
    YoreFilePromise *promise = [[YoreFilePromise alloc] initWithEntry:snapshot[index]];
    NSFilePromiseProvider *provider = [[NSFilePromiseProvider alloc] initWithFileType:promise.entry[@"children"] ? @"public.folder" : @"public.data" delegate:promise];
    provider.userInfo = promise;
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:provider];
    [item setDraggingFrame:NSMakeRect(point.x + index * 3, point.y + index * 3, 32, 32) contents:icon];
    [promises addObject:promise];
    [items addObject:item];
  }
  self.promises = promises;
  self.dragEnded = NO;
  self.expectsWrite = NO;
  NSDraggingSession *session = [self.view beginDraggingSessionWithItems:items event:self.mouseEvent source:self];
  if (!session) {
    self.dragEnded = YES;
    for (YoreFilePromise *promise in self.promises) [promise retire];
    self.promises = nil;
    return NO;
  }
  session.animatesToStartingPositionsOnCancelOrFail = YES;
  return YES;
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session
    sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return context == NSDraggingContextOutsideApplication ? NSDragOperationCopy : NSDragOperationNone;
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
  if (traceDrag()) std::fprintf(stderr, "[native-file-drag] end %.1f,%.1f operation=%lu\n", point.x, point.y, (unsigned long)operation);
  self.expectsWrite = operation != NSDragOperationNone;
  self.dragEnded = YES;
  if (!self.expectsWrite) for (YoreFilePromise *promise in self.promises) [promise retire];
}
- (void)draggingSession:(NSDraggingSession *)session movedToPoint:(NSPoint)point {
  if (traceDrag()) std::fprintf(stderr, "[native-file-drag] move %.1f,%.1f\n", point.x, point.y);
}
- (void)detach {
  if (self.mouseMonitor) { [NSEvent removeMonitor:self.mouseMonitor]; self.mouseMonitor = nil; }
  for (YoreFilePromise *promise in self.promises) [promise retire];
  self.mouseEvent = nil;
  self.view = nil;
}
- (void)dealloc { if (_mouseMonitor) [NSEvent removeMonitor:_mouseMonitor]; }
@end
