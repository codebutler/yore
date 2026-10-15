#import <PDFKit/PDFKit.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>

#define PDF_EXPORT extern "C" __attribute__((visibility("default")))

namespace {
NSMutableDictionary<NSNumber *, PDFDocument *> *documents() {
  static NSMutableDictionary<NSNumber *, PDFDocument *> *opened = [NSMutableDictionary new];
  return opened;
}

PDFDocument *document(uint32_t id) { return documents()[@(id)]; }

PDFPage *page(uint32_t id, int32_t index) {
  PDFDocument *doc = document(id);
  if (!doc || index < 0 || index >= doc.pageCount) return nil;
  return [doc pageAtIndex:index];
}

int32_t copyData(NSData *data, uint8_t *out, size_t capacity) {
  if (!data || data.length > INT32_MAX) return -1;
  if (capacity >= data.length && out) memcpy(out, data.bytes, data.length);
  return static_cast<int32_t>(data.length);
}

int32_t copyString(NSString *value, uint8_t *out, size_t capacity) {
  return copyData([value dataUsingEncoding:NSUTF8StringEncoding], out, capacity);
}

NSArray *outlineChildren(PDFOutline *parent, PDFDocument *doc) {
  NSMutableArray *entries = [NSMutableArray array];
  for (NSInteger i = 0; i < parent.numberOfChildren; ++i) {
    PDFOutline *child = [parent childAtIndex:i];
    PDFDestination *destination = child.destination;
    if (!destination && [child.action isKindOfClass:PDFActionGoTo.class])
      destination = ((PDFActionGoTo *)child.action).destination;
    NSInteger index = destination.page ? [doc indexForPage:destination.page] : NSNotFound;
    [entries addObject:@{
      @"title": child.label ?: @"Untitled",
      @"page": index == NSNotFound ? NSNull.null : @(index),
      @"children": outlineChildren(child, doc)
    }];
  }
  return entries;
}

NSData *json(id value) {
  return [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
}
} // namespace

// Status 1 asks for a password; 2 means the file is invalid. A second status
// 1 after a supplied password lets the caller ask again with retry=true.
PDF_EXPORT uint32_t yp_open(const uint8_t *bytes, size_t length, const uint8_t *password,
                            size_t passwordLength, int32_t hasPassword, int32_t *status) {
  @autoreleasepool {
    if (status) *status = 2;
    if (!bytes || !length || !status) return 0;
    PDFDocument *doc = [[PDFDocument alloc] initWithData:[NSData dataWithBytes:bytes length:length]];
    if (!doc) return 0;
    if (doc.isLocked) {
      if (!hasPassword) { *status = 1; return 0; }
      NSString *given = [[NSString alloc] initWithBytes:password length:passwordLength
                                               encoding:NSUTF8StringEncoding];
      if (!given || ![doc unlockWithPassword:given]) { *status = 1; return 0; }
    }
    if (!doc.pageCount) return 0;
    static uint32_t next = 1;
    uint32_t id = next++;
    if (!id) id = next++;
    documents()[@(id)] = doc;
    *status = 0;
    return id;
  }
}

PDF_EXPORT int32_t yp_page_count(uint32_t id) {
  @autoreleasepool { PDFDocument *doc = document(id); return doc ? (int32_t)doc.pageCount : -1; }
}

PDF_EXPORT int32_t yp_page_size(uint32_t id, int32_t index, double *widthHeight) {
  @autoreleasepool {
    PDFPage *p = page(id, index);
    if (!p || !widthHeight) return 0;
    NSRect bounds = [p boundsForBox:kPDFDisplayBoxMediaBox];
    widthHeight[0] = NSWidth(bounds);
    widthHeight[1] = NSHeight(bounds);
    return 1;
  }
}

PDF_EXPORT int32_t yp_page_text(uint32_t id, int32_t index, uint8_t *out, size_t capacity) {
  @autoreleasepool {
    PDFPage *p = page(id, index);
    return p ? copyString(p.string ?: @"", out, capacity) : -1;
  }
}

PDF_EXPORT int32_t yp_outline(uint32_t id, uint8_t *out, size_t capacity) {
  @autoreleasepool {
    PDFDocument *doc = document(id);
    return doc ? copyData(json(doc.outlineRoot ? outlineChildren(doc.outlineRoot, doc) : @[]), out,
                          capacity) : -1;
  }
}

PDF_EXPORT int32_t yp_text_runs(uint32_t id, int32_t index, uint8_t *out, size_t capacity) {
  @autoreleasepool {
    PDFPage *p = page(id, index);
    if (!p) return -1;
    NSString *content = p.string ?: @"";
    CGFloat height = NSHeight([p boundsForBox:kPDFDisplayBoxMediaBox]);
    NSMutableArray *runs = [NSMutableArray array];
    [content enumerateSubstringsInRange:NSMakeRange(0, content.length)
                               options:NSStringEnumerationByComposedCharacterSequences
                            usingBlock:^(NSString *text, NSRange range, NSRange, BOOL *) {
      NSRect box = NSZeroRect;
      for (NSUInteger i = range.location; i < NSMaxRange(range); ++i)
        box = NSUnionRect(box, [p characterBoundsAtIndex:i]);
      const double width = NSWidth(box);
      NSMutableArray *edges = [NSMutableArray arrayWithObject:@0];
      for (NSUInteger i = 1; i <= text.length; ++i)
        [edges addObject:@(width * (double)i / (double)text.length)];
      [runs addObject:@{
        @"text": text,
        @"left": @(NSMinX(box)),
        @"top": @(height - NSMaxY(box)),
        @"width": @(width),
        @"height": @(NSHeight(box)),
        @"edges": edges,
        @"eol": @([text isEqualToString:@"\n"] || [text isEqualToString:@"\r"])
      }];
    }];
    return copyData(json(runs), out, capacity);
  }
}

PDF_EXPORT int32_t yp_raster(uint32_t id, int32_t index, double scale, uint8_t *out,
                             size_t capacity, uint32_t *widthHeight) {
  @autoreleasepool {
    PDFPage *p = page(id, index);
    if (!p || !widthHeight || !std::isfinite(scale) || scale <= 0) return -1;
    NSRect box = [p boundsForBox:kPDFDisplayBoxMediaBox];
    double width = std::ceil(NSWidth(box) * scale);
    double height = std::ceil(NSHeight(box) * scale);
    if (width < 1 || height < 1 || width * height > 16'000'000) return -1;
    const uint32_t w = (uint32_t)width, h = (uint32_t)height;
    widthHeight[0] = w;
    widthHeight[1] = h;
    const size_t length = (size_t)w * h * 4;
    if (!out || capacity < length) return (int32_t)length;
    CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(out, w, h, 8, w * 4, color,
        static_cast<CGBitmapInfo>(kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big));
    CGColorSpaceRelease(color);
    if (!context) return -1;
    memset(out, 0, length);
    CGContextTranslateCTM(context, 0, h);
    CGContextScaleCTM(context, scale, -scale);
    [p drawWithBox:kPDFDisplayBoxMediaBox toContext:context];
    CGContextRelease(context);
    // The shared canvas contract stores straight RGBA, not CoreGraphics'
    // premultiplied bytes. Convert in place, preserving transparent pixels.
    for (size_t i = 0; i < length; i += 4) {
      uint8_t alpha = out[i + 3];
      if (alpha && alpha < 255)
        for (int channel = 0; channel < 3; ++channel)
          out[i + channel] = (uint8_t)std::min(255, (int)std::round(out[i + channel] * 255.0 / alpha));
    }
    return (int32_t)length;
  }
}

PDF_EXPORT int32_t yp_close(uint32_t id) {
  @autoreleasepool {
    NSNumber *key = @(id);
    if (!documents()[key]) return 0;
    [documents() removeObjectForKey:key];
    return 1;
  }
}
