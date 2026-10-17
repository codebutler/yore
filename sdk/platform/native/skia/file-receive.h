#import <AppKit/AppKit.h>

// Inbound virtual files (#1394): drags whose items are file PROMISES (Mail
// attachments, Photos, a browser's image) rather than existing paths. SDL's
// window accepts only paths, so a transparent, non-hit-testable view above
// SDL's content registers for the promise types alone. A drag that also
// carries file URLs is handed to SDL's window unchanged.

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
 *  window points), 26 a promise drop accepted at x,y as `token`, 27 that
 *  drop's files materialized (`text` is JSON: `{root, paths}` or
 *  `{root, error}`). Always called on the main thread. */
typedef void (^YoreDropEmit)(int kind, double x, double y, uint64_t token, NSString *text);

@interface YoreFilePromiseDestination : NSView <NSDraggingDestination>
/** Places itself above `content`'s subviews, sized with it. */
- (instancetype)initWithContent:(NSView *)content emit:(YoreDropEmit)emit;
/** Materializes a drop's items — each a promise (`YorePromisedFiles`) or
 *  an existing file's URL, kept as its path — into a fresh owned temporary
 *  directory, and emits 26 now and 27 when every promised file has landed
 *  or failed. NO (and nothing emitted) when there is nothing to receive or
 *  after detach. */
- (BOOL)receive:(NSArray *)items x:(double)x y:(double)y;
/** Drops still materializing. */
- (NSUInteger)materializing;
/** Unregisters, removes itself, ignores late callbacks and deletes every
 *  directory it created. */
- (void)detach;
@end
