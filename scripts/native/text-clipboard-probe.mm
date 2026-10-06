#import <AppKit/AppKit.h>
static NSArray<NSPasteboardItem *> *saved;
static NSInteger ownedChange;
extern "C" int clipboard_save() {
  @autoreleasepool {
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    NSInteger before = board.changeCount;
    NSMutableArray *items = [NSMutableArray new];
    for (NSPasteboardItem *source in board.pasteboardItems) {
      NSPasteboardItem *copy = [NSPasteboardItem new];
      for (NSPasteboardType type in source.types) {
        NSData *data = [source dataForType:type];
        if (!data || ![copy setData:data forType:type]) return 0;
      }
      [items addObject:copy];
    }
    if (before != board.changeCount) return 0;
    saved = items;
    ownedChange = before;
    return 1;
  }
}
extern "C" void clipboard_owned() { ownedChange = NSPasteboard.generalPasteboard.changeCount; }
extern "C" int clipboard_restore() {
  @autoreleasepool {
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    if (!saved) return 0;
    if (board.changeCount != ownedChange) { saved = nil; return 2; }
    [board clearContents];
    BOOL result = !saved.count || [board writeObjects:saved];
    saved = nil;
    return result ? 1 : 0;
  }
}

extern "C" int clipboard_count() { return (int)NSPasteboard.generalPasteboard.changeCount; }
