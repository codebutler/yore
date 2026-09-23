#import <AppKit/AppKit.h>
#import <CoreVideo/CoreVideo.h>

#include "phase2-appkit-surface.h"

#include "phase2-pattern.h"

#include <atomic>
#include <cmath>
#include <map>
#include <new>
#include <utility>

namespace yore::native::phase2::helper {

namespace {

struct DisplayContext {
  std::atomic<bool> stopping{false};
  std::atomic<bool> pending{false};
  std::atomic<uint64_t> ticks{0};
};

std::mutex displayRegistryMutex;
std::map<uint64_t, DisplayContext *> displayRegistry;
std::atomic<uint64_t> nextDisplayToken{1};

struct ProviderContext {
  std::shared_ptr<PatternPresentationBridge> bridge;
  std::shared_ptr<PatternPool> pool;
  FrameCommit commit;
  bool armed = false;
};

void ReleaseProvider(void *info, const void *, size_t) {
  std::unique_ptr<ProviderContext> context(
      static_cast<ProviderContext *>(info));
  if (!context || !context->armed)
    return;
  SurfaceEvent event;
  event.kind = SurfaceEventKind::ConsumerReleased;
  event.commit = context->commit;
  context->bridge->QueueSupervisor(std::move(event));
}

CVReturn DisplayCallback(CVDisplayLinkRef, const CVTimeStamp *,
                         const CVTimeStamp *, CVOptionFlags, CVOptionFlags *,
                         void *userInfo) {
  std::lock_guard<std::mutex> lock(displayRegistryMutex);
  uint64_t token =
      static_cast<uint64_t>(reinterpret_cast<uintptr_t>(userInfo));
  auto found = displayRegistry.find(token);
  if (found == displayRegistry.end())
    return kCVReturnSuccess;
  DisplayContext *context = found->second;
  if (!context->stopping.load(std::memory_order_acquire)) {
    context->ticks.fetch_add(1, std::memory_order_relaxed);
    context->pending.store(true, std::memory_order_release);
  }
  return kCVReturnSuccess;
}

} // namespace

} // namespace yore::native::phase2::helper

@interface YorePatternView : NSView
@property(nonatomic, assign) CGImageRef presentedImage;
- (void)replacePresentedImage:(CGImageRef)image;
@end

@implementation YorePatternView
- (BOOL)isFlipped { return YES; }
- (void)dealloc {
  if (_presentedImage)
    CGImageRelease(_presentedImage);
}
- (void)replacePresentedImage:(CGImageRef)image {
  if (image)
    CGImageRetain(image);
  if (_presentedImage)
    CGImageRelease(_presentedImage);
  _presentedImage = image;
  [self setNeedsDisplay:YES];
}
- (void)drawRect:(NSRect)dirtyRect {
  [super drawRect:dirtyRect];
  CGContextRef context = NSGraphicsContext.currentContext.CGContext;
  CGContextSetRGBFillColor(context, 0.08, 0.08, 0.09, 1.0);
  CGContextFillRect(context, NSRectToCGRect(self.bounds));
  if (!_presentedImage)
    return;
  CGContextSaveGState(context);
  CGContextSetInterpolationQuality(context, kCGInterpolationNone);
  CGContextTranslateCTM(context, 0, NSHeight(self.bounds));
  CGContextScaleCTM(context, 1, -1);
  CGContextDrawImage(context, NSRectToCGRect(self.bounds), _presentedImage);
  CGContextRestoreGState(context);
}
@end

void PublishPatternGeometry(void *owner);

@interface YorePatternWindowDelegate : NSObject <NSWindowDelegate>
@property(nonatomic, assign) void *owner;
@end

@implementation YorePatternWindowDelegate
- (void)windowDidResize:(NSNotification *)notification {
  (void)notification;
  PublishPatternGeometry(self.owner);
}
- (void)windowDidChangeBackingProperties:(NSNotification *)notification {
  (void)notification;
  PublishPatternGeometry(self.owner);
}
- (BOOL)windowShouldClose:(NSWindow *)sender {
  (void)sender;
  return NO;
}
@end

namespace yore::native::phase2::helper {

struct PatternAppKitSurface::Impl {
  struct PendingImage {
    CGImageRef image = nullptr;
    FrameCommit commit;
    SurfaceIdentity identity;
    std::shared_ptr<PatternPool> pool;
  };

  std::shared_ptr<PatternPresentationBridge> bridge;
  NSWindow *window = nil;
  YorePatternView *view = nil;
  YorePatternWindowDelegate *delegate = nil;
  std::map<uint64_t, PendingImage> pending;
  std::shared_ptr<PatternPool> currentPool;
  FrameCommit currentCommit;
  bool hasCurrent = false;
  SurfaceGeometry lastGeometry;
  uint64_t nextGeometryRevision = 1;
  CVDisplayLinkRef displayLink = nullptr;
  DisplayContext *display = nullptr;
  uint64_t displayToken = 0;
  uint64_t consumedDisplayTicks = 0;
  bool tornDown = false;

  uint64_t DisplayTicks() const {
    return display ? display->ticks.load(std::memory_order_acquire)
                   : consumedDisplayTicks;
  }

  void QueueFatal(const std::string &detail) {
    SurfaceEvent event;
    event.kind = SurfaceEventKind::Fatal;
    event.detail = detail;
    event.displayTicks = DisplayTicks();
    bridge->QueueSupervisor(std::move(event));
  }

  SurfaceGeometry Geometry() {
    NSRect bounds = view.bounds;
    double scale = window.backingScaleFactor;
    SurfaceGeometry geometry;
    geometry.revision = nextGeometryRevision++;
    geometry.logicalWidth = NSWidth(bounds);
    geometry.logicalHeight = NSHeight(bounds);
    geometry.scale = scale;
    geometry.pixelWidth = static_cast<uint32_t>(
        std::max(1.0, std::ceil(geometry.logicalWidth * scale)));
    geometry.pixelHeight = static_cast<uint32_t>(
        std::max(1.0, std::ceil(geometry.logicalHeight * scale)));
    return geometry;
  }

  void PublishGeometry() {
    if (tornDown || !window || !view)
      return;
    SurfaceGeometry geometry = Geometry();
    if (lastGeometry.revision != 0 &&
        geometry.logicalWidth == lastGeometry.logicalWidth &&
        geometry.logicalHeight == lastGeometry.logicalHeight &&
        geometry.scale == lastGeometry.scale)
      return;
    lastGeometry = geometry;
    SurfaceEvent event;
    event.kind = SurfaceEventKind::Geometry;
    event.geometry = geometry;
    event.displayTicks = DisplayTicks();
    if (!bridge->QueueSupervisor(std::move(event)))
      QueueFatal("AppKit geometry event queue overflow");
  }

  void Prepare(const MainCommand &command) {
    SurfaceEvent event;
    event.token = command.token;
    event.commit = command.commit;
    event.identity = command.identity;
    event.displayTicks = DisplayTicks();
    event.previousImageRetained = view.presentedImage != nullptr;
    if (command.injectPreparationFailure) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "injected-resize-image-preparation-failure";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    if (!command.pool ||
        command.commit.slot >= kSlotCount ||
        pending.contains(command.token)) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "invalid-frame-preparation-request";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    std::span<const uint8_t> pixels =
        command.pool->PixelBytesForPresentation(command.commit.slot);
    const SurfaceOffer &offer = command.pool->offer();
    if (pixels.size() != offer.layout.pixelBytes) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "mapped-pixel-span-mismatch";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    auto *context = new (std::nothrow) ProviderContext{
        bridge, command.pool, command.commit, false};
    if (!context) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "provider-context-allocation-failed";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    CGDataProviderRef provider = CGDataProviderCreateWithData(
        context, pixels.data(), pixels.size(), ReleaseProvider);
    CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
    CGImageRef image = provider && colorSpace
                           ? CGImageCreate(
                                 offer.layout.width, offer.layout.height, 8, 32,
                                 offer.layout.rowBytes, colorSpace,
                                 static_cast<CGBitmapInfo>(
                                     kCGBitmapByteOrder32Little |
                                     static_cast<uint32_t>(
                                         kCGImageAlphaPremultipliedFirst)),
                                 provider, nullptr, false,
                                 kCGRenderingIntentDefault)
                           : nullptr;
    if (colorSpace)
      CGColorSpaceRelease(colorSpace);
    if (provider)
      CGDataProviderRelease(provider);
    else
      delete context;
    if (!image) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "cgimage-creation-failed";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    try {
      pending.emplace(command.token,
                      PendingImage{image, command.commit, command.identity,
                                   command.pool});
    } catch (const std::bad_alloc &) {
      CGImageRelease(image);
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "pending-image-capacity";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    context->armed = true;
    event.kind = SurfaceEventKind::FramePrepared;
    if (!bridge->QueueSupervisor(std::move(event))) {
      context->armed = false;
      pending.erase(command.token);
      CGImageRelease(image);
      QueueFatal("Prepared-frame event queue overflow");
    }
  }

  void Install(const MainCommand &command) {
    auto found = pending.find(command.token);
    if (found == pending.end()) {
      QueueFatal("Unknown prepared-frame install token");
      return;
    }
    PendingImage value = std::move(found->second);
    pending.erase(found);
    [view replacePresentedImage:value.image];
    CGImageRelease(value.image);
    currentPool = std::move(value.pool);
    currentCommit = value.commit;
    hasCurrent = true;
    SurfaceEvent event;
    event.kind = SurfaceEventKind::FrameInstalled;
    event.token = command.token;
    event.commit = currentCommit;
    event.identity = value.identity;
    event.displayTicks = DisplayTicks();
    bridge->QueueSupervisor(std::move(event));
  }

  void Discard(const MainCommand &command) {
    auto found = pending.find(command.token);
    if (found == pending.end())
      return;
    PendingImage value = std::move(found->second);
    pending.erase(found);
    CGImageRelease(value.image);
    SurfaceEvent event;
    event.kind = SurfaceEventKind::FrameDiscarded;
    event.token = command.token;
    event.commit = value.commit;
    event.identity = value.identity;
    event.discardPhase = FrameDiscardPhase::Prepared;
    event.displayTicks = DisplayTicks();
    event.sharedReadComplete = false;
    event.consumerReleaseRequired =
        command.consumerReleaseRequiredOnDiscard;
    event.ownedCopyDiscarded = true;
    bridge->QueueSupervisor(std::move(event));
  }

  void ClearImages() {
    for (auto &[token, value] : pending) {
      (void)token;
      CGImageRelease(value.image);
    }
    pending.clear();
    [view replacePresentedImage:nil];
    currentPool.reset();
    hasCurrent = false;
    SurfaceEvent event;
    event.kind = SurfaceEventKind::ImagesCleared;
    event.displayTicks = DisplayTicks();
    bridge->QueueSupervisor(std::move(event));
  }

  void Capture(const std::string &path) {
    SurfaceEvent event;
    event.kind = SurfaceEventKind::ViewCaptured;
    event.commit = currentCommit;
    event.displayTicks = DisplayTicks();
    if (!hasCurrent || path.rfind("/private/tmp/", 0) != 0) {
      event.detail = "invalid-capture-request";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    [view displayIfNeeded];
    NSRect bounds = view.bounds;
    NSBitmapImageRep *bitmap =
        [view bitmapImageRepForCachingDisplayInRect:bounds];
    if (!bitmap) {
      event.detail = "bitmap-allocation-failed";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    [view cacheDisplayInRect:bounds toBitmapImageRep:bitmap];
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG
                                       properties:@{}];
    if (!png || ![png writeToFile:[NSString stringWithUTF8String:path.c_str()]
                       atomically:YES]) {
      event.detail = "png-write-failed";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    event.bitmapWidth = static_cast<uint32_t>(bitmap.pixelsWide);
    event.bitmapHeight = static_cast<uint32_t>(bitmap.pixelsHigh);
    auto sample = [&](NSInteger x, NSInteger y) {
      NSColor *color = [[bitmap colorAtX:x y:y]
          colorUsingColorSpace:NSColorSpace.deviceRGBColorSpace];
      return std::array<uint8_t, 4>{
          static_cast<uint8_t>(std::lround(color.redComponent * 255.0)),
          static_cast<uint8_t>(std::lround(color.greenComponent * 255.0)),
          static_cast<uint8_t>(std::lround(color.blueComponent * 255.0)),
          static_cast<uint8_t>(std::lround(color.alphaComponent * 255.0))};
    };
    event.topLeftRgba = sample(0, bitmap.pixelsHigh - 1);
    event.bottomLeftRgba = sample(0, 0);
    bridge->QueueSupervisor(std::move(event));
  }

  void StopDisplay() {
    if (!display)
      return;
    display->stopping.store(true, std::memory_order_release);
    if (displayLink) {
      CVDisplayLinkStop(displayLink);
      {
        std::lock_guard<std::mutex> lock(displayRegistryMutex);
        displayRegistry.erase(displayToken);
      }
      consumedDisplayTicks =
          display->ticks.load(std::memory_order_acquire);
      CVDisplayLinkRelease(displayLink);
      displayLink = nullptr;
      displayToken = 0;
    }
    delete display;
    display = nullptr;
  }
};

} // namespace yore::native::phase2::helper

void PublishPatternGeometry(void *owner) {
  if (owner)
    static_cast<yore::native::phase2::helper::PatternAppKitSurface::Impl *>(
        owner)
        ->PublishGeometry();
}

namespace yore::native::phase2::helper {

PatternAppKitSurface::PatternAppKitSurface() = default;
PatternAppKitSurface::~PatternAppKitSurface() { Teardown(); }

std::unique_ptr<PatternAppKitSurface>
PatternAppKitSurface::Create(std::shared_ptr<PatternPresentationBridge> bridge,
                             std::string *error) {
  if (![NSThread isMainThread] || !bridge || !error)
    return nullptr;
  auto surface = std::unique_ptr<PatternAppKitSurface>(
      new (std::nothrow) PatternAppKitSurface());
  if (!surface) {
    *error = "Could not allocate AppKit pattern surface";
    return nullptr;
  }
  surface->impl_ = std::make_unique<Impl>();
  Impl *impl = surface->impl_.get();
  impl->bridge = std::move(bridge);
  @try {
    NSApplication *application = [NSApplication sharedApplication];
    [application setActivationPolicy:NSApplicationActivationPolicyRegular];
    [application finishLaunching];
    NSUInteger style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                       NSWindowStyleMaskMiniaturizable |
                       NSWindowStyleMaskResizable;
    impl->window = [[NSWindow alloc]
        initWithContentRect:NSMakeRect(0, 0, 320, 200)
                 styleMask:style
                   backing:NSBackingStoreBuffered
                     defer:NO];
    impl->window.releasedWhenClosed = NO;
    impl->view = [[YorePatternView alloc]
        initWithFrame:NSMakeRect(0, 0, 320, 200)];
    impl->delegate = [[YorePatternWindowDelegate alloc] init];
    impl->delegate.owner = impl;
    impl->window.delegate = impl->delegate;
    impl->window.contentView = impl->view;
    impl->window.title = @"Yore Native Shared Surface Probe";
    [impl->window center];
    [impl->window makeKeyAndOrderFront:nil];
    [application activateIgnoringOtherApps:YES];
  } @catch (NSException *exception) {
    *error = (exception.reason ?: @"AppKit surface creation failed").UTF8String;
    surface->Teardown();
    return nullptr;
  }

  impl->display = new (std::nothrow) DisplayContext();
  impl->displayToken = nextDisplayToken.fetch_add(1, std::memory_order_relaxed);
  CVReturn created =
      impl->display ? CVDisplayLinkCreateWithActiveCGDisplays(&impl->displayLink)
                    : kCVReturnError;
  if (!impl->display || impl->displayToken == 0 ||
      created != kCVReturnSuccess || !impl->displayLink ||
      CVDisplayLinkSetOutputCallback(
          impl->displayLink, DisplayCallback,
          reinterpret_cast<void *>(
              static_cast<uintptr_t>(impl->displayToken))) !=
          kCVReturnSuccess) {
    *error = "Could not create AppKit pattern display callback";
    surface->Teardown();
    return nullptr;
  }
  {
    std::lock_guard<std::mutex> lock(displayRegistryMutex);
    displayRegistry.emplace(impl->displayToken, impl->display);
  }
  if (CVDisplayLinkStart(impl->displayLink) != kCVReturnSuccess) {
    *error = "Could not start AppKit pattern display callback";
    surface->Teardown();
    return nullptr;
  }
  impl->PublishGeometry();
  return surface;
}

void PatternAppKitSurface::DrainCommands() {
  if (!impl_ || impl_->tornDown)
    return;
  MainCommand command;
  for (size_t count = 0; count < 32 && impl_->bridge->TakeMain(&command);
       count++) {
    switch (command.kind) {
    case MainCommandKind::PrepareFrame:
      impl_->Prepare(command);
      break;
    case MainCommandKind::InstallPrepared:
      impl_->Install(command);
      break;
    case MainCommandKind::DiscardPrepared:
      impl_->Discard(command);
      break;
    case MainCommandKind::ResizeWindow:
      [impl_->window setContentSize:NSMakeSize(command.width, command.height)];
      impl_->PublishGeometry();
      break;
    case MainCommandKind::CaptureView:
      impl_->Capture(command.path);
      break;
    case MainCommandKind::CaptureCheckpoint:
      impl_->QueueFatal(
          "Catalog checkpoint capture is unavailable in the AppKit baseline");
      break;
    case MainCommandKind::SetOccluded:
      [impl_->window orderOut:nil];
      break;
    case MainCommandKind::ClearImages:
      impl_->ClearImages();
      break;
    }
    command = {};
  }
}

void PatternAppKitSurface::ConsumeDisplayTick() {
  if (!impl_ || impl_->tornDown || !impl_->display)
    return;
  if (impl_->display->pending.exchange(false, std::memory_order_acq_rel))
    [impl_->view displayIfNeeded];
}

void PatternAppKitSurface::Teardown() {
  if (!impl_ || impl_->tornDown)
    return;
  impl_->tornDown = true;
  impl_->StopDisplay();
  impl_->ClearImages();
  if (impl_->delegate)
    impl_->delegate.owner = nullptr;
  if (impl_->window) {
    impl_->window.delegate = nil;
    [impl_->window orderOut:nil];
    [impl_->window close];
  }
  impl_->window = nil;
  impl_->view = nil;
  impl_->delegate = nil;
}

} // namespace yore::native::phase2::helper
