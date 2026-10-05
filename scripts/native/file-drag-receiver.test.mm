// Test-only independent AppKit destination for the OS file-promise protocol.
#import <AppKit/AppKit.h>
#include <cstdio>
static NSString *destination;
@interface Receiver : NSView <NSDraggingDestination>
@end
@implementation Receiver
- (instancetype)initWithFrame:(NSRect)frame { if((self=[super initWithFrame:frame])) [self registerForDraggedTypes:[NSFilePromiseReceiver readableDraggedTypes]]; return self; }
- (void)drawRect:(NSRect)rect { [[NSColor blueColor] setFill]; NSRectFill(rect); }
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { fprintf(stderr,"ENTER\n");return NSDragOperationCopy; }
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)sender { return NSDragOperationCopy; }
- (BOOL)prepareForDragOperation:(id<NSDraggingInfo>)sender { return YES; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
 NSArray *receivers=[[sender draggingPasteboard] readObjectsForClasses:@[[NSFilePromiseReceiver class]] options:nil];
 fprintf(stderr,"DROP %lu\n",receivers.count);
 for(NSFilePromiseReceiver *receiver in receivers) {
  [receiver receivePromisedFilesAtDestination:[NSURL fileURLWithPath:destination isDirectory:YES] options:@{} operationQueue:[NSOperationQueue mainQueue] reader:^(NSURL *url, NSError *error){
   fprintf(stderr,"FILE %s ERROR %s\n",url.path.UTF8String,error.localizedDescription.UTF8String);
   if(!error) [@"done" writeToFile:[destination stringByAppendingPathComponent:@"receipt"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
   [NSApp stop:nil];
   [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
  }];
 }
 return receivers.count>0;
}
@end
int main(int argc,char **argv) { @autoreleasepool {
 destination=[NSString stringWithUTF8String:argv[1]];
 [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
 NSWindow *window=[[NSWindow alloc] initWithContentRect:NSMakeRect(20,100,260,260) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
 window.releasedWhenClosed=NO;
 window.title=@"Yore drop test receiver"; window.contentView=[[Receiver alloc] initWithFrame:NSMakeRect(0,0,260,260)];
 window.level=NSFloatingWindowLevel; [window orderFrontRegardless]; [NSApp finishLaunching];
 
 fprintf(stdout,"READY\n"); fflush(stdout); [NSApp run]; [window close]; return 0;
}}
