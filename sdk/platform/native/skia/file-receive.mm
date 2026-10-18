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

static NSError *dropError(NSString *message) {
  return [NSError errorWithDomain:@"YoreFileDrop" code:1
      userInfo:@{NSLocalizedDescriptionKey: message}];
}

/** An alias resolved to its target, as SDL resolves a dropped alias. Keep
 *  the URL rather than reducing it to a path: paths have no security scope. */
static NSURL *resolvedURL(NSURL *url, NSError **error) {
  NSNumber *alias = nil;
  [url getResourceValue:&alias forKey:NSURLIsAliasFileKey error:nil];
  if (alias.boolValue) {
    NSData *bookmark = [NSURL bookmarkDataWithContentsOfURL:url error:error];
    NSURL *target = bookmark ? [NSURL URLByResolvingBookmarkData:bookmark
        options:NSURLBookmarkResolutionWithoutMounting | NSURLBookmarkResolutionWithoutUI
        relativeToURL:nil bookmarkDataIsStale:nil error:error] : nil;
    if (!target && !*error) *error = dropError(@"the dropped alias could not be resolved");
    return target;
  }
  return url;
}
static BOOL validCopiedName(NSString *name) {
  if (!name.length || [name isEqualToString:@"."] || [name isEqualToString:@".."]) return NO;
  for (NSUInteger i = 0; i < name.length; i++) {
    unichar c = [name characterAtIndex:i];
    if (c == '/' || c == ':' || c == '\\' || c == 0) return NO;
  }
  return YES;
}

@implementation YoreFilePromiseDestination {
  YoreDropEmit _emit;
  NSOperationQueue *_queue;
  NSMutableArray<NSString *> *_roots;
  NSMutableSet<YorePromiseBatch *> *_batches;
  uint64_t _nextToken;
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
      NSMutableOrderedSet *types = [NSMutableOrderedSet orderedSetWithArray:NSFilePromiseReceiver.readableDraggedTypes];
      [types addObject:NSPasteboardTypeFileURL];
      [self registerForDraggedTypes:types.array];
    }
  }
  return self;
}

// Never a click, cursor or accessibility target: only a drag destination.
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isOpaque { return NO; }
- (BOOL)isAccessibilityElement { return NO; }

- (NSDragOperation)operationFor:(id<NSDraggingInfo>)sender {
  // Match SDL's copy/generic choice for promises and file URLs alike.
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
/** One entry per item. AppKit takes the first readable class, so prefer a
 *  promise when an item also advertises a URL: the promise can be the
 *  higher-quality representation. */
- (NSArray *)itemsFor:(id<NSDraggingInfo>)sender {
  return [sender.draggingPasteboard readObjectsForClasses:@[ NSFilePromiseReceiver.class, NSURL.class ]
      options:fileURLsOnly()] ?: @[];
}
- (void)emit:(int)kind token:(uint64_t)token text:(NSString *)text {
  if (!_retired && _emit) _emit(kind, _x, _y, token, text);
}

// Both path URLs and promises use one receipt: the target is captured before
// any asynchronous copy/read, and the source URL's scope stays open only
// while the native host makes its private copy.
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
  if (traceReceive())
    std::fprintf(stderr, "[native-file-drag] receive entered types=%s\n",
                 sender.draggingPasteboard.types.description.UTF8String);
  const NSDragOperation operation = [self operationFor:sender];
  if (operation == NSDragOperationNone) return operation;
  [self locate:sender];
  [self emit:13 token:0 text:nil];
  [self emit:14 token:0 text:nil];
  return operation;
}
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)sender {
  const NSDragOperation operation = [self operationFor:sender];
  if (operation == NSDragOperationNone) return operation;
  [self locate:sender];
  [self emit:14 token:0 text:nil];
  return operation;
}
- (void)draggingExited:(id<NSDraggingInfo>)sender {
  [self emit:16 token:0 text:nil];
}
- (BOOL)wantsPeriodicDraggingUpdates { return NO; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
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
  // Count every item before the first reader can report.
  NSMutableArray<NSString *> *destinations = [NSMutableArray array];
  for (NSUInteger index = 0; index < items.count; index++) {
    [batch.paths addObject:[NSMutableArray array]];
    NSString *destination = [root stringByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)index]];
    if (mkdir(destination.fileSystemRepresentation, 0700) != 0) destination = nil;
    [destinations addObject:destination ?: @""];
    batch.remaining += [items[index] isKindOfClass:NSURL.class]
        ? 1 : MAX((NSUInteger)1, ((id<YorePromisedFiles>)items[index]).fileTypes.count);
  }
  // Holds the batch open while the loop below may report synchronously.
  batch.remaining++;
  __weak YoreFilePromiseDestination *weakSelf = self;
  for (NSUInteger index = 0; index < items.count; index++) {
    if ([items[index] isKindOfClass:NSURL.class]) {
      NSURL *url = items[index];
      NSString *destination = destinations[index];
      if (!destination.length) {
        [self landed:batch index:index path:nil error:@"could not create the file destination"];
        continue;
      }
      [_queue addOperationWithBlock:^{ @autoreleasepool {
        NSError *error = nil;
        NSString *path = nil;
        BOOL sourceScope = NO;
        NSURL *source = nil;
        BOOL targetScope = NO;
        @try {
          sourceScope = [url startAccessingSecurityScopedResource];
          source = resolvedURL(url, &error);
          targetScope = source && source != url && [source startAccessingSecurityScopedResource];
          if (source && !source.isFileURL) error = dropError(@"the dropped URL is not a file");
          if (source && !error) {
            NSString *name = source.lastPathComponent;
            if (!validCopiedName(name)) error = dropError(@"the dropped file has an invalid name");
            else {
              NSURL *target = [[NSURL fileURLWithPath:destination isDirectory:YES] URLByAppendingPathComponent:name];
              if ([[NSFileManager defaultManager] copyItemAtURL:source toURL:target error:&error])
                path = target.path;
            }
          }
        } @catch (NSException *exception) {
          error = dropError(exception.reason ?: exception.name);
        } @finally {
          if (targetScope) [source stopAccessingSecurityScopedResource];
          if (sourceScope) [url stopAccessingSecurityScopedResource];
        }
        NSString *failure = error.localizedDescription;
        dispatch_async(dispatch_get_main_queue(), ^{
          if (weakSelf) [weakSelf landed:batch index:index path:path error:failure];
          else [[NSFileManager defaultManager] removeItemAtPath:batch.root error:nil];
        });
      }}];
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
  if (_retired) {
    [[NSFileManager defaultManager] removeItemAtPath:batch.root error:nil];
    return;
  }
  if (![_batches containsObject:batch] || !batch.remaining) return;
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
