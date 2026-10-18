#import <AppKit/AppKit.h>

// Inbound OS files (#1394): file URLs and virtual file promises are copied
// into an owned temporary root before Bun reads them. A path string loses
// the security scope carried by a Finder URL in a sandboxed host.

/** What the destination needs of an NSFilePromiseReceiver (it adopts this),
 *  so a test can stand in for the drag server. */
@protocol YorePromisedFiles <NSObject>
@property(readonly, copy) NSArray<NSString *> *fileTypes;
- (void)receivePromisedFilesAtDestination:(NSURL *)destination
                                  options:(NSDictionary *)options
                           operationQueue:(NSOperationQueue *)queue
                                   reader:(void (^)(NSURL *fileURL, NSError *error))reader;
@end

/** One host event: 13 begin, 14 over, 16 leave (the SDL drop kinds, in
 *  window points), 26 a drop accepted at x,y as `token`, 27 that
 *  drop's files materialized (`text` is JSON: `{root, paths}` or
 *  `{root, error}`). Always called on the main thread. */
typedef void (^YoreDropEmit)(int kind, double x, double y, uint64_t token, NSString *text);

@interface YoreFilePromiseDestination : NSView <NSDraggingDestination>
/** Places itself above `content`'s subviews, sized with it. */
- (instancetype)initWithContent:(NSView *)content emit:(YoreDropEmit)emit;
/** Materializes a drop's items — each a promise (`YorePromisedFiles`) or
 *  an existing file URL — into a fresh owned temporary directory, and
 *  emits 26 now and 27 when every file has landed
 *  or failed. NO (and nothing emitted) when there is nothing to receive or
 *  after detach. */
- (BOOL)receive:(NSArray *)items x:(double)x y:(double)y;
/** Drops still materializing. */
- (NSUInteger)materializing;
/** Unregisters, removes itself, ignores late callbacks and deletes every
 *  directory it created. */
- (void)detach;
@end
