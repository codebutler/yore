// Protocol/lifetime controls without an interactive WindowServer gesture.
// Includes the production private peer, not a second implementation.
#import "../../sdk/platform/native/skia/file-drag.mm"
#include <cassert>
#include <sys/stat.h>

static NSError *writePromise(YoreFilePromise *promise, NSURL *url) {
  __block NSError *failure = nil;
  __block BOOL completed = NO;
  [promise filePromiseProvider:nil writePromiseToURL:url completionHandler:^(NSError *error) {
    failure = error;
    completed = YES;
  }];
  assert(completed);
  return failure;
}
int main(int argc, char **argv) { @autoreleasepool {
  assert(argc == 2);
  NSURL *directory = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
  unsigned char raw[] = {0, 255, 17, 128, 0};
  NSMutableData *source = [NSMutableData dataWithBytes:raw length:sizeof(raw)];
  YoreFilePromise *binary = [[YoreFilePromise alloc] initWithName:@"é.bin" data:source];
  [source resetBytesInRange:NSMakeRange(0, source.length)];
  NSURL *output = [directory URLByAppendingPathComponent:@"é.bin"];
  assert(writePromise(binary, output) == nil);
  assert(binary.writeEnded && !binary.failure);
  assert([[NSData dataWithContentsOfURL:output] isEqual:[NSData dataWithBytes:raw length:sizeof(raw)]]);
  NSURL *duplicate = [directory URLByAppendingPathComponent:@"duplicate.bin"];
  assert(writePromise(binary, duplicate) != nil);
  assert(![[NSFileManager defaultManager] fileExistsAtPath:duplicate.path]);

  YoreFilePromise *empty = [[YoreFilePromise alloc] initWithName:@"empty" data:[NSData data]];
  NSURL *emptyOutput = [directory URLByAppendingPathComponent:@"empty"];
  assert(writePromise(empty, emptyOutput) == nil);
  assert([[NSFileManager defaultManager] fileExistsAtPath:emptyOutput.path]);
  assert([NSData dataWithContentsOfURL:emptyOutput].length == 0);

  // The production batch owner remains pending until every promised member
  // has completed, retaining independent immutable snapshots and failures.
  YoreFileDragPeer *peer = [[YoreFileDragPeer alloc] initWithView:nil];
  YoreFilePromise *one = [[YoreFilePromise alloc] initWithName:@"first" data:source];
  YoreFilePromise *two = [[YoreFilePromise alloc] initWithName:@"second" data:[NSData data]];
  peer.promises = @[one, two];
  peer.expectsWrite = YES;
  assert([peer pending]);
  assert(writePromise(one, [directory URLByAppendingPathComponent:@"first"]) == nil);
  assert([peer pending]);
  assert(writePromise(two, [directory URLByAppendingPathComponent:@"second"]) == nil);
  assert(![peer pending]);
  [peer detach];

  YoreFilePromise *retired = [[YoreFilePromise alloc] initWithName:@"retired" data:source];
  [retired retire];
  assert(writePromise(retired, duplicate) != nil);
  assert(![[NSFileManager defaultManager] fileExistsAtPath:duplicate.path]);

  YoreFilePromise *conflict = [[YoreFilePromise alloc] initWithName:@"é.bin" data:source];
  assert(writePromise(conflict, output) != nil);
  assert(conflict.failure && conflict.writeEnded);
  assert([[NSData dataWithContentsOfURL:output] isEqual:[NSData dataWithBytes:raw length:sizeof(raw)]]);

  NSURL *readOnly = [directory URLByAppendingPathComponent:@"read-only" isDirectory:YES];
  assert([[NSFileManager defaultManager] createDirectoryAtURL:readOnly withIntermediateDirectories:NO attributes:nil error:nil]);
  assert(chmod(readOnly.path.UTF8String, 0500) == 0);
  YoreFilePromise *denied = [[YoreFilePromise alloc] initWithName:@"denied" data:source];
  assert(writePromise(denied, [readOnly URLByAppendingPathComponent:@"denied"]) != nil);
  assert(denied.failure && denied.writeEnded);
  assert(chmod(readOnly.path.UTF8String, 0700) == 0);
  puts("FILE_PROMISE_CLOSED");
  return 0;
}}
