#import <AppKit/AppKit.h>

// Private OS projection. Snapshots are already password-redacted by the shared
// renderer. Setters enqueue intent; only the TypeScript editing owner mutates.
@interface YoreTextAccessibilityPeer : NSObject
- (instancetype)initWithView:(NSView *)view
                     action:(void (^)(uint64_t token, uint64_t revision, int kind, NSUInteger start,
                                      NSUInteger length, NSString *text))action;
- (void)updateToken:(uint64_t)token
          revision:(uint64_t)revision
             label:(NSString *)label
              text:(NSString *)text
         selection:(NSRange)selection
        selections:(NSArray<NSValue *> *)selections
             lines:(NSArray<NSValue *> *)lines
             frame:(NSRect)frame
         multiline:(BOOL)multiline
          readOnly:(BOOL)readOnly
         protected:(BOOL)protectedText
         composing:(BOOL)composing;
- (void)clear;
- (void)setGeometry:(BOOL (^)(uint64_t token, uint64_t revision, NSRange range, NSRect *frame))geometry;
- (void)setHit:(BOOL (^)(uint64_t token, uint64_t revision, NSPoint point, NSRange *range))hit;
- (void)detach;
/** The focused field's element, or nil. */
- (NSAccessibilityElement *)element;
/** Once set, the peer stops adding its element to the view itself: the
 *  desktop's tree (accessibility-tree.h) places it where the field sits, and
 *  `placement` is called whenever the element is replaced or removed. */
- (void)setPlacement:(void (^)(void))placement;
@end
