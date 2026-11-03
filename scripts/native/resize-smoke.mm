#import <Cocoa/Cocoa.h>
extern "C" void resizeWindow(int number, int width, int height) {
 @autoreleasepool {
  NSWindow *window = [NSApp windowWithWindowNumber:number];
  NSRect frame = window.frame;
  frame.size = NSMakeSize(width,height);
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
   context.duration = 0.35;
   [window.animator setFrame:frame display:YES];
  } completionHandler:nil];
 }
}
extern "C" void zoomWindow(int number) {
 @autoreleasepool {
  [[NSApp windowWithWindowNumber:number] zoom:nil];
 }
}
