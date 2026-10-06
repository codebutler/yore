#import <AppKit/AppKit.h>

// Private AppKit transport. Toolkit policy supplies an already prepared byte
// snapshot. The provider owns it through the OS promise completion callback.
@interface YoreFileDragPeer : NSObject <NSDraggingSource>
- (instancetype)initWithView:(NSView *)view;
- (BOOL)beginEntries:(NSArray<NSDictionary *> *)entries;
- (BOOL)beginFiles:(NSArray<NSString *> *)names data:(NSArray<NSData *> *)data;
- (BOOL)beginFile:(NSString *)name data:(NSData *)data;
- (BOOL)pending;
- (NSString *)failure;
- (void)detach;
@end
