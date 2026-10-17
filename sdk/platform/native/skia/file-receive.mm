#import "file-receive.h"
#include <cstdio>
#include <cstdlib>
#include <climits>
#include <cstring>
#include <sys/stat.h>

@interface NSFilePromiseReceiver (Yore) <YorePromisedFiles>
@end
@implementation NSFilePromiseReceiver (Yore)
@end

static bool traceReceive() { return std::getenv("YORE_NATIVE_FILE_DRAG_TRACE") != nullptr; }

/** One accepted promise drop: every reader reports here, once. */
@interface YorePromiseBatch : NSObject
@property(nonatomic) uint64_t token;
@property(nonatomic, copy) NSString *root;
@property(nonatomic) NSUInteger remaining;
@property(nonatomic, strong) NSMutableArray<NSMutableArray<NSString *> *> *paths;
@property(nonatomic, strong) NSMutableArray<NSString *> *errors;
@end
@implementation YorePromiseBatch
@end

/** An alias resolved to its target, as SDL resolves a dropped alias. */
static NSString *resolvedPath(NSURL *url) {
  NSNumber *alias = nil;
  [url getResourceValue:&alias forKey:NSURLIsAliasFileKey error:nil];
  if (alias.boolValue) {
    NSData *bookmark = [NSURL bookmarkDataWithContentsOfURL:url error:nil];
    NSURL *target = bookmark ? [NSURL URLByResolvingBookmarkData:bookmark
        options:NSURLBookmarkResolutionWithoutMounting | NSURLBookmarkResolutionWithoutUI
        relativeToURL:nil bookmarkDataIsStale:nil error:nil] : nil;
    if (target) url = target;
  }
  return url.path;
}

@implementation YoreFilePromiseDestination {
  YoreDropEmit _emit;
  NSOperationQueue *_queue;
  NSMutableArray<NSString *> *_roots;
  NSMutableSet<YorePromiseBatch *> *_batches;
  uint64_t _nextToken;
  BOOL _forward;
  BOOL _retired;
  double _x, _y;
}

- (instancetype)initWithContent:(NSView *)content emit:(YoreDropEmit)emit {
  if ((self = [super initWithFrame:content ? content.bounds : NSZeroRect])) {
    _emit = [emit copy];
    _queue = [[NSOperationQueue alloc] init];
    _queue.maxConcurrentOperationCount = 1;
    _roots = [NSMutableArray array];
    _batches = [NSMutableSet set];
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    if (content) {
      [content addSubview:self positioned:NSWindowAbove relativeTo:nil];
      [self registerForDraggedTypes:NSFilePromiseReceiver.readableDraggedTypes];
    }
  }
  return self;
}

// Never a click, cursor or accessibility target: only a drag destination.
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isOpaque { return NO; }
- (BOOL)isAccessibilityElement { return NO; }

- (NSDragOperation)operationFor:(id<NSDraggingInfo>)sender {
  // SDL's own choice, so a promise and a path drop answer the same.
  const NSDragOperation mask = sender.draggingSourceOperationMask;
  if ((mask & NSDragOperationGeneric) == NSDragOperationGeneric) return NSDragOperationGeneric;
  if ((mask & NSDragOperationCopy) == NSDragOperationCopy) return NSDragOperationCopy;
  return NSDragOperationNone;
}
/** Window points with SDL's origin: top-left of the content. */
- (void)locate:(id<NSDraggingInfo>)sender {
  const NSPoint point = sender.draggingLocation;
  _x = point.x;
  _y = self.superview.bounds.size.height - point.y;
}
static NSDictionary *fileURLsOnly() { return @{NSPasteboardURLReadingFileURLsOnlyKey: @YES}; }
/** Every item is an existing file: SDL's window reads such a drag. */
- (BOOL)onlyPaths:(id<NSDraggingInfo>)sender {
  NSPasteboard *pasteboard = sender.draggingPasteboard;
  NSArray *urls = [pasteboard readObjectsForClasses:@[ NSURL.class ] options:fileURLsOnly()];
  return urls.count && urls.count == pasteboard.pasteboardItems.count;
}
/** One entry per item: its existing file's URL when it has one, else its
 *  promise. */
- (NSArray *)itemsFor:(id<NSDraggingInfo>)sender {
  return [sender.draggingPasteboard readObjectsForClasses:@[ NSURL.class, NSFilePromiseReceiver.class ]
      options:fileURLsOnly()] ?: @[];
}
- (void)emit:(int)kind token:(uint64_t)token text:(NSString *)text {
  if (!_retired && _emit) _emit(kind, _x, _y, token, text);
}

// A drag of existing files only is SDL's: its window reads them as it always
// has. A drag with any promise is handled here, its path items included.
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
  if (traceReceive())
    std::fprintf(stderr, "[native-file-drag] receive entered types=%s\n",
                 sender.draggingPasteboard.types.description.UTF8String);
  _forward = [self onlyPaths:sender];
  if (_forward) return [(id<NSDraggingDestination>)self.window draggingEntered:sender];
  const NSDragOperation operation = [self operationFor:sender];
  if (operation == NSDragOperationNone) return operation;
  [self locate:sender];
  [self emit:13 token:0 text:nil];
  [self emit:14 token:0 text:nil];
  return operation;
}
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)sender {
  if (_forward) return [(id<NSDraggingDestination>)self.window draggingUpdated:sender];
  const NSDragOperation operation = [self operationFor:sender];
  if (operation == NSDragOperationNone) return operation;
  [self locate:sender];
  [self emit:14 token:0 text:nil];
  return operation;
}
- (void)draggingExited:(id<NSDraggingInfo>)sender {
  if (_forward) {
    [(id<NSDraggingDestination>)self.window draggingExited:sender];
    return;
  }
  [self emit:16 token:0 text:nil];
}
- (BOOL)wantsPeriodicDraggingUpdates { return NO; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
  if (_forward) return [(id<NSDraggingDestination>)self.window performDragOperation:sender];
  [self locate:sender];
  if ([self receive:[self itemsFor:sender] x:_x y:_y]) return YES;
  [self emit:16 token:0 text:nil];
  return NO;
}

- (NSString *)makeRoot {
  NSString *pattern = [NSTemporaryDirectory() stringByAppendingPathComponent:@"yore-promise-XXXXXX"];
  char buffer[PATH_MAX];
  if (std::strlen(pattern.fileSystemRepresentation) >= sizeof(buffer)) return nil;
  std::strcpy(buffer, pattern.fileSystemRepresentation);
  if (!mkdtemp(buffer)) return nil;
  char real[PATH_MAX];
  const char *resolved = realpath(buffer, real);
  const char *chosen = resolved ? resolved : buffer;
  NSString *root = [[NSFileManager defaultManager] stringWithFileSystemRepresentation:chosen
                                                                              length:std::strlen(chosen)];
  [_roots addObject:root];
  return root;
}

- (BOOL)receive:(NSArray *)items x:(double)x y:(double)y {
  if (_retired || !items.count) return NO;
  NSString *root = [self makeRoot];
  if (!root) return NO;
  _x = x;
  _y = y;
  YorePromiseBatch *batch = [[YorePromiseBatch alloc] init];
  batch.token = ++_nextToken;
  batch.root = root;
  batch.paths = [NSMutableArray array];
  batch.errors = [NSMutableArray array];
  [_batches addObject:batch];
  [self emit:26 token:batch.token text:nil];
  // Count every promised file before the first reader can report.
  NSMutableArray<NSString *> *destinations = [NSMutableArray array];
  for (NSUInteger index = 0; index < items.count; index++) {
    [batch.paths addObject:[NSMutableArray array]];
    if ([items[index] isKindOfClass:NSURL.class]) {
      [destinations addObject:@""];
      continue;
    }
    NSString *destination = [root stringByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)index]];
    if (mkdir(destination.fileSystemRepresentation, 0700) != 0) destination = nil;
    [destinations addObject:destination ?: @""];
    batch.remaining += MAX((NSUInteger)1, ((id<YorePromisedFiles>)items[index]).fileTypes.count);
  }
  // Holds the batch open while the loop below may report synchronously.
  batch.remaining++;
  __weak YoreFilePromiseDestination *weakSelf = self;
  for (NSUInteger index = 0; index < items.count; index++) {
    if ([items[index] isKindOfClass:NSURL.class]) {
      // An existing file in a mixed drag: the path itself, as SDL reads it.
      [batch.paths[index] addObject:resolvedPath((NSURL *)items[index])];
      continue;
    }
    id<YorePromisedFiles> receiver = items[index];
    const NSUInteger expected = MAX((NSUInteger)1, receiver.fileTypes.count);
    NSString *destination = destinations[index];
    if (!destination.length) {
      for (NSUInteger n = 0; n < expected; n++)
        [self landed:batch index:index path:nil error:@"could not create the promise destination"];
      continue;
    }
    @try {
      [receiver receivePromisedFilesAtDestination:[NSURL fileURLWithPath:destination isDirectory:YES]
          options:@{}
          operationQueue:_queue
          reader:^(NSURL *url, NSError *error) {
            // Where the file landed must be inside its own destination: a
            // name such as "../x" from the source is not trusted.
            NSString *path = nil;
            NSString *failure = error.localizedDescription;
            if (!failure) {
              // realpath, not URLByResolvingSymlinksInPath, which drops /private.
              char real[PATH_MAX];
              const char *parent = url.isFileURL
                  ? realpath(url.URLByDeletingLastPathComponent.fileSystemRepresentation, real)
                  : nullptr;
              if (parent && std::strcmp(parent, destination.fileSystemRepresentation) == 0)
                path = [destination stringByAppendingPathComponent:url.lastPathComponent];
              else
                failure = @"the promised file landed outside its destination";
            }
            dispatch_async(dispatch_get_main_queue(), ^{
              [weakSelf landed:batch index:index path:path error:failure];
            });
          }];
    } @catch (NSException *exception) {
      for (NSUInteger n = 0; n < expected; n++)
        [self landed:batch index:index path:nil error:exception.reason ?: exception.name];
    }
  }
  [self finish:batch];
  return YES;
}

- (void)landed:(YorePromiseBatch *)batch index:(NSUInteger)index path:(NSString *)path error:(NSString *)error {
  if (_retired || ![_batches containsObject:batch] || !batch.remaining) return;
  if (path) [batch.paths[index] addObject:path];
  else [batch.errors addObject:error ?: @"the promised file did not arrive"];
  if (traceReceive())
    std::fprintf(stderr, "[native-file-drag] receive landed %s%s\n", path ? path.UTF8String : "",
                 path ? "" : (error ?: @"").UTF8String);
  [self finish:batch];
}

- (void)finish:(YorePromiseBatch *)batch {
  if (--batch.remaining) return;
  [_batches removeObject:batch];
  NSMutableDictionary *result = [NSMutableDictionary dictionaryWithObject:batch.root forKey:@"root"];
  if (batch.errors.count) {
    result[@"error"] = [batch.errors componentsJoinedByString:@"; "];
  } else {
    NSMutableArray *paths = [NSMutableArray array];
    for (NSArray *group in batch.paths) [paths addObjectsFromArray:group];
    result[@"paths"] = paths;
  }
  NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  [self emit:27 token:batch.token text:[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
}

- (NSUInteger)materializing { return _batches.count; }

- (void)detach {
  if (_retired) return;
  _retired = YES;
  _emit = nil;
  [_batches removeAllObjects];
  [self unregisterDraggedTypes];
  [self removeFromSuperview];
  // A source still writing into a removed directory sees a failed write.
  for (NSString *root in _roots) [[NSFileManager defaultManager] removeItemAtPath:root error:nil];
  [_roots removeAllObjects];
}
@end
