#import "file-panels.h"
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

enum : int { kShowing = 0, kPicked = 1, kCancelled = 2, kIdle = -2 };

static NSString *stringField(NSDictionary *request, NSString *key) {
  id value = request[key];
  return [value isKindOfClass:NSString.class] && [value length] ? value : nil;
}

static NSArray<NSString *> *stringsField(NSDictionary *request, NSString *key) {
  id value = request[key];
  if (![value isKindOfClass:NSArray.class]) return @[];
  NSMutableArray *strings = [NSMutableArray array];
  for (id item in value)
    if ([item isKindOfClass:NSString.class] && [item length]) [strings addObject:item];
  return strings;
}

// The content types a request names: filename extensions, MIME types and
// type identifiers. Empty: any file.
static NSArray<UTType *> *contentTypes(NSDictionary *request) {
  NSMutableArray<UTType *> *types = [NSMutableArray array];
  for (NSString *extension in stringsField(request, @"extensions")) {
    UTType *type = [UTType typeWithFilenameExtension:extension];
    if (type) [types addObject:type];
  }
  for (NSString *mime in stringsField(request, @"mimeTypes")) {
    UTType *type = [UTType typeWithMIMEType:mime];
    if (type) [types addObject:type];
  }
  for (NSString *identifier in stringsField(request, @"typeIdentifiers")) {
    UTType *type = [UTType typeWithIdentifier:identifier];
    if (type) [types addObject:type];
  }
  return types;
}

@implementation YoreFilePanels {
  NSSavePanel *_panel;
  int _state;
  NSArray<NSString *> *_paths;
  NSString *_failure;
}

+ (instancetype)shared {
  static YoreFilePanels *panels;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    panels = [[YoreFilePanels alloc] init];
  });
  return panels;
}

- (instancetype)init {
  if ((self = [super init])) _state = kIdle;
  return self;
}

- (BOOL)openRequest:(NSData *)json window:(NSWindow *)window {
  if (_state == kShowing) {
    _failure = @"a file panel is already showing";
    return NO;
  }
  _state = kIdle;
  _paths = nil;
  _failure = nil;
  NSError *error = nil;
  id parsed = [NSJSONSerialization JSONObjectWithData:json options:0 error:&error];
  if (![parsed isKindOfClass:NSDictionary.class]) {
    _failure = @"the file panel request is not a JSON object";
    return NO;
  }
  NSDictionary *request = parsed;
  NSString *mode = stringField(request, @"mode");
  BOOL save = [mode isEqualToString:@"save"];
  if (!save && ![mode isEqualToString:@"file"] && ![mode isEqualToString:@"directory"] &&
      ![mode isEqualToString:@"any"]) {
    _failure = @"the file panel request has no known mode";
    return NO;
  }

  NSSavePanel *panel;
  if (save) {
    panel = [NSSavePanel savePanel];
    panel.canCreateDirectories = YES;
    if (NSString *name = stringField(request, @"defaultName")) panel.nameFieldStringValue = name;
  } else {
    NSOpenPanel *open = [NSOpenPanel openPanel];
    open.canChooseFiles = ![mode isEqualToString:@"directory"];
    open.canChooseDirectories = ![mode isEqualToString:@"file"];
    open.allowsMultipleSelection = [request[@"multiple"] isEqual:@YES];
    open.resolvesAliases = YES;
    panel = open;
  }
  if (NSString *title = stringField(request, @"title")) panel.title = title;
  if (NSString *message = stringField(request, @"message")) panel.message = message;
  if (NSString *prompt = stringField(request, @"okLabel")) panel.prompt = prompt;
  if (NSString *start = stringField(request, @"startPath"))
    panel.directoryURL = [NSURL fileURLWithPath:start isDirectory:YES];
  NSArray<UTType *> *types = contentTypes(request);
  // A folder panel shows folders whatever the types say.
  if (types.count && ![mode isEqualToString:@"directory"]) panel.allowedContentTypes = types;

  _panel = panel;
  _state = kShowing;
  __weak YoreFilePanels *weakSelf = self;
  __weak NSSavePanel *weakPanel = panel;
  void (^done)(NSModalResponse) = ^(NSModalResponse response) {
    YoreFilePanels *strongSelf = weakSelf;
    NSSavePanel *finished = weakPanel;
    if (!strongSelf || !finished || strongSelf->_panel != finished) return;
    [strongSelf closed:finished response:response];
  };
  if (window)
    [panel beginSheetModalForWindow:window completionHandler:done];
  else
    [panel beginWithCompletionHandler:done];
  return YES;
}

- (void)closed:(NSSavePanel *)panel response:(NSModalResponse)response {
  _panel = nil;
  if (response != NSModalResponseOK) {
    _state = kCancelled;
    return;
  }
  NSMutableArray<NSString *> *paths = [NSMutableArray array];
  if ([panel isKindOfClass:NSOpenPanel.class]) {
    for (NSURL *url in ((NSOpenPanel *)panel).URLs)
      if (url.path) [paths addObject:url.path];
  } else if (panel.URL.path) {
    [paths addObject:panel.URL.path];
  }
  _paths = paths;
  _state = paths.count ? kPicked : kCancelled;
}

- (void)cancel {
  if (_state != kShowing || !_panel) return;
  NSSavePanel *panel = _panel;
  if (panel.sheetParent)
    [panel.sheetParent endSheet:panel returnCode:NSModalResponseCancel];
  else
    [panel cancel:nil];
  // A panel that closed without calling back still counts as cancelled.
  if (_panel == panel && !panel.isVisible) [self closed:panel response:NSModalResponseCancel];
}

- (int)state { return _state; }
- (NSArray<NSString *> *)paths { return _paths ?: @[]; }
- (NSString *)failure { return _failure; }

- (void)finish {
  if (_state == kShowing) return;
  _state = kIdle;
  _paths = nil;
  _failure = nil;
}

- (NSString *)trash:(NSString *)path failure:(NSString **)failure {
  NSURL *trashed = nil;
  NSError *error = nil;
  BOOL moved = [NSFileManager.defaultManager trashItemAtURL:[NSURL fileURLWithPath:path]
                                           resultingItemURL:&trashed
                                                      error:&error];
  if (!moved || !trashed.path) {
    *failure = error.localizedDescription ?: @"the item could not be moved to the Trash";
    return nil;
  }
  return trashed.path;
}
@end
