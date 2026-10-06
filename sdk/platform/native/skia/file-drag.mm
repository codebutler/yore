#import "file-drag.h"
#include <cstdio>
#include <cstdlib>

static bool traceDrag() { return std::getenv("YORE_NATIVE_FILE_DRAG_TRACE") != nullptr; }

// One immutable snapshot per OS promise. The provider retains this delegate
// through userInfo, so a late callback never reads a subsequent drag's bytes.
@interface YoreFilePromise : NSObject <NSFilePromiseProviderDelegate>
@property(nonatomic, readonly) NSData *bytes;
@property(nonatomic, readonly) NSString *name;
@property(nonatomic, readonly) NSOperationQueue *queue;
@property(atomic) BOOL writeEnded;
@property(atomic, copy) NSString *failure;
- (instancetype)initWithName:(NSString *)name data:(NSData *)data;
- (void)retire;
- (BOOL)writing;
@end

@implementation YoreFilePromise {
  BOOL _writeStarted;
  BOOL _retired;
}
- (instancetype)initWithName:(NSString *)name data:(NSData *)data {
  if ((self = [super init])) {
    _name = [name copy];
    _bytes = [data copy];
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
    [self.bytes writeToURL:url options:NSDataWritingWithoutOverwriting error:&error];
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
  if ([self pending] || !self.mouseEvent || !self.view.window || !names.count || names.count != data.count) return NO;
  NSMutableSet *seen = [NSMutableSet set];
  for (NSString *name in names) {
    if (!name.length || [name isEqual:@"."] || [name isEqual:@".."] || [seen containsObject:name] ||
        [name rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/:"]].location != NSNotFound)
      return NO;
    [seen addObject:name];
  }
  for (YoreFilePromise *promise in self.promises) [promise retire];
  NSMutableArray *promises = [NSMutableArray array];
  NSMutableArray *items = [NSMutableArray array];
  NSPoint point = [self.view convertPoint:self.mouseEvent.locationInWindow fromView:nil];
  NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:@"/nonexistent-yore-export"];
  for (NSUInteger index = 0; index < names.count; index++) {
    YoreFilePromise *promise = [[YoreFilePromise alloc] initWithName:names[index] data:data[index]];
    NSFilePromiseProvider *provider = [[NSFilePromiseProvider alloc] initWithFileType:@"public.data" delegate:promise];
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
