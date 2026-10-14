#import "print.h"
#import <PDFKit/PDFKit.h>

// The document's pages, one paper page each, drawn 1:1 on the paper: the PDF
// already carries the document's margins. A printer only reaches its
// imageable area, which AppKit lays the view's pages into, so each page is
// drawn shifted by that area's offset (PDFKit's own print operation instead
// moves and scales the page into it).
@interface YorePrintView : NSView
- (instancetype)initWithDocument:(PDFDocument *)document info:(NSPrintInfo *)info;
@end

@implementation YorePrintView {
  PDFDocument *_document;
  NSSize _paper;
  NSRect _imageable;
}
- (instancetype)initWithDocument:(PDFDocument *)document info:(NSPrintInfo *)info {
  NSRect imageable = info.imageablePageBounds;
  if ((self = [super initWithFrame:NSMakeRect(0, 0, imageable.size.width,
                                              imageable.size.height * document.pageCount)])) {
    _document = document;
    _paper = info.paperSize;
    _imageable = imageable;
  }
  return self;
}
- (BOOL)isFlipped { return YES; }
- (BOOL)knowsPageRange:(NSRangePointer)range {
  *range = NSMakeRange(1, _document.pageCount);
  return YES;
}
- (NSRect)rectForPage:(NSInteger)number {
  return NSMakeRect(0, (number - 1) * _imageable.size.height, _imageable.size.width,
                    _imageable.size.height);
}
- (void)drawRect:(NSRect)dirty {
  CGContextRef context = NSGraphicsContext.currentContext.CGContext;
  // Paper space to the imageable area: its left and its top inset.
  CGFloat left = NSMinX(_imageable), top = _paper.height - NSMaxY(_imageable);
  for (NSUInteger index = 0; index < _document.pageCount; index++) {
    NSRect slot = [self rectForPage:index + 1];
    if (!NSIntersectsRect(slot, dirty)) continue;
    CGContextSaveGState(context);
    CGContextClipToRect(context, slot);
    // Flipped view: put the paper's bottom-left corner in place, PDF space up.
    CGContextTranslateCTM(context, NSMinX(slot) - left, NSMinY(slot) - top + _paper.height);
    CGContextScaleCTM(context, 1, -1);
    [[_document pageAtIndex:index] drawWithBox:kPDFDisplayBoxMediaBox toContext:context];
    CGContextRestoreGState(context);
  }
}
@end

@implementation YorePrintPeer {
  __weak NSWindow *_window;
  BOOL _pending;
  BOOL _completed;
  NSString *_failure;
}

- (instancetype)initWithWindow:(NSWindow *)window {
  if ((self = [super init])) _window = window;
  return self;
}

- (BOOL)printPdf:(NSData *)pdf title:(NSString *)title landscape:(BOOL)landscape
     destination:(NSString *)destination {
  _failure = nil;
  _completed = NO;
  if (_pending) {
    _failure = @"a print is already in progress";
    return NO;
  }
  PDFDocument *document = [[PDFDocument alloc] initWithData:pdf];
  if (!document || document.pageCount == 0) {
    _failure = @"the print document is not a readable PDF";
    return NO;
  }
  NSPrintInfo *info = [[NSPrintInfo sharedPrintInfo] copy];
  // The paper is the document's page: its size as portrait paper, turned.
  NSSize page = [[document pageAtIndex:0] boundsForBox:kPDFDisplayBoxMediaBox].size;
  info.paperSize = NSMakeSize(MIN(page.width, page.height), MAX(page.width, page.height));
  info.orientation = landscape ? NSPaperOrientationLandscape : NSPaperOrientationPortrait;
  info.horizontallyCentered = NO;
  info.verticallyCentered = NO;
  info.horizontalPagination = NSPrintingPaginationModeClip;
  info.verticalPagination = NSPrintingPaginationModeClip;
  if (destination.length) {
    info.jobDisposition = NSPrintSaveJob;
    info.dictionary[NSPrintJobSavingURL] = [NSURL fileURLWithPath:destination];
  }
  // The margins are the printer's own: the page's are in the PDF.
  NSRect imageable = info.imageablePageBounds;
  info.leftMargin = NSMinX(imageable);
  info.bottomMargin = NSMinY(imageable);
  info.rightMargin = info.paperSize.width - NSMaxX(imageable);
  info.topMargin = info.paperSize.height - NSMaxY(imageable);
  YorePrintView *view = [[YorePrintView alloc] initWithDocument:document info:info];
  NSPrintOperation *operation = [NSPrintOperation printOperationWithView:view printInfo:info];
  if (!operation) {
    _failure = @"the print operation could not be made";
    return NO;
  }
  operation.jobTitle = title.length ? title : nil;
  NSWindow *window = _window;
  if (destination.length || !window) {
    // No panel to answer: run the job now. A destination is a test's file;
    // a host with no window prints with the panel as its own modal.
    operation.showsPrintPanel = destination.length == 0;
    operation.showsProgressPanel = NO;
    _completed = [operation runOperation];
    if (!_completed && destination.length) _failure = @"the print job failed";
    return YES;
  }
  _pending = YES;
  [operation runOperationModalForWindow:window
                               delegate:self
                         didRunSelector:@selector(printOperationDidRun:success:contextInfo:)
                            contextInfo:nullptr];
  return YES;
}

- (void)printOperationDidRun:(NSPrintOperation *)operation
                     success:(BOOL)success
                 contextInfo:(void *)contextInfo {
  _pending = NO;
  _completed = success;
}

- (BOOL)pending { return _pending; }
- (BOOL)completed { return _completed; }
- (NSString *)failure { return _failure; }
- (void)detach { _window = nil; }
@end
