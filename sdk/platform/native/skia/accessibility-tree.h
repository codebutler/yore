#import <AppKit/AppKit.h>

#import "text-accessibility.h"

// The whole desktop's accessibility tree on macOS: one NSAccessibilityElement
// per accessible widget (sdk/platform/renderer/accessible-tree.ts), kept by
// identity across updates, children of the SDL window's content view. The
// focused text field's element is the text peer's (text-accessibility.h),
// placed where that field sits in the tree. Actions only enqueue intent:
// `action(kind, root, widget)` with kind 0 = press, 1 = focus; the shared
// renderer decides what they do.
@interface YoreAccessibilityTree : NSObject
- (instancetype)initWithView:(NSView *)view
                        text:(YoreTextAccessibilityPeer *)text
                      action:(void (^)(int kind, uint64_t root, uint64_t widget))action;
/** Replaces the tree with `roots` (validated JSON: an array of
 *  `{ root, nodes }`, each node `{ id, role, name, children, … }`). */
- (void)applyRoots:(NSArray *)roots;
/** Measures an element's frame when it is asked for: `frame(root, widget,
 *  &rect)` fills the rect in the view's top-left coordinates. */
- (void)setFrame:(BOOL (^)(uint64_t root, uint64_t widget, NSRect *frame))frame;
- (void)clear;
- (void)detach;
@end
