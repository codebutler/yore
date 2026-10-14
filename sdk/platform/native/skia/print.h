#import <AppKit/AppKit.h>

// Private AppKit transport for printing. Toolkit policy supplies a finished
// PDF; this hands it to the macOS print panel, as a sheet on the desktop's
// window, or (a test's destination) saves the job to a file with no panel.
@interface YorePrintPeer : NSObject
- (instancetype)initWithWindow:(NSWindow *)window;
// Starts a print. NO with `failure` set when the PDF cannot be read or a
// print is already showing.
- (BOOL)printPdf:(NSData *)pdf title:(NSString *)title landscape:(BOOL)landscape
     destination:(NSString *)destination;
- (BOOL)pending;
// The last print's outcome once it is no longer pending: completed,
// cancelled (the user closed the panel), or failed with `failure`.
- (BOOL)completed;
- (NSString *)failure;
- (void)detach;
@end
