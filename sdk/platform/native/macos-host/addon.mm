#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>

#include <node_api.h>

#include <atomic>
#include <cmath>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <limits>
#include <mutex>
#include <string>
#include <unordered_map>

constexpr size_t kMaximumDiscreteEvents = 256;
constexpr NSUInteger kMaximumAppKitEventsPerPoll = 64;
constexpr double kMaximumPumpMilliseconds = 2.0;

struct PointerValue {
  std::string phase;
  double x = 0;
  double y = 0;
  int button = 0;
  uint64_t modifiers = 0;
};

struct KeyValue {
  std::string phase;
  std::string key;
  unsigned short keyCode = 0;
  bool repeat = false;
  uint64_t modifiers = 0;
};

enum class DiscreteKind { Pointer, Key };

struct DiscreteValue {
  DiscreteKind kind;
  PointerValue pointer;
  KeyValue key;
};

struct DisplayLinkContext {
  std::atomic<bool> stopping{false};
  std::atomic<bool> framePending{false};
  std::atomic<uint64_t> frameHostTime{0};
  std::atomic<uint64_t> callbacksAfterStop{0};
};

std::mutex displayRegistryMutex;
std::unordered_map<uint64_t, DisplayLinkContext *> displayRegistry;
std::atomic<uint64_t> nextDisplayToken{1};

@class NativePixelView;
@class NativeWindowDelegate;

struct HostState {
  __strong NSWindow *window = nil;
  __strong NativePixelView *view = nil;
  __strong NativeWindowDelegate *delegate = nil;
  CVDisplayLinkRef displayLink = nullptr;
  DisplayLinkContext *display = nullptr;
  uint64_t displayToken = 0;
  bool disposed = false;
  bool allowClose = false;
  bool closeRequested = false;
  bool closedPending = false;
  bool viewportPending = false;
  bool focusPending = false;
  bool focused = false;
  std::deque<DiscreteValue> discrete;
  bool inputLossPending = false;
  uint64_t droppedDiscrete = 0;
  uint64_t presentedFrames = 0;
  uint64_t callbacksAfterStop = 0;
};

void QueueViewport(HostState *state) {
  if (state && !state->disposed) state->viewportPending = true;
}

void QueueFocus(HostState *state, bool focused) {
  if (!state || state->disposed) return;
  state->focused = focused;
  state->focusPending = true;
}

void QueuePointer(HostState *state, PointerValue value) {
  if (!state || state->disposed) return;
  if (value.phase == "move" && !state->discrete.empty() &&
      state->discrete.back().kind == DiscreteKind::Pointer &&
      state->discrete.back().pointer.phase == "move") {
    state->discrete.back().pointer = std::move(value);
    return;
  }
  if (state->discrete.size() == kMaximumDiscreteEvents) {
    state->droppedDiscrete++;
    state->inputLossPending = true;
    return;
  }
  DiscreteValue event;
  event.kind = DiscreteKind::Pointer;
  event.pointer = std::move(value);
  state->discrete.push_back(std::move(event));
}

void QueueKey(HostState *state, KeyValue value) {
  if (!state || state->disposed) return;
  if (state->discrete.size() == kMaximumDiscreteEvents) {
    state->droppedDiscrete++;
    state->inputLossPending = true;
    return;
  }
  DiscreteValue event;
  event.kind = DiscreteKind::Key;
  event.key = std::move(value);
  state->discrete.push_back(std::move(event));
}

@interface NativePixelView : NSView
@property(nonatomic, assign) HostState *hostState;
@property(nonatomic, assign) CGImageRef presentedImage;
@property(nonatomic, strong) NSTrackingArea *hostTrackingArea;
- (void)replacePresentedImage:(CGImageRef)image;
- (PointerValue)pointerValue:(NSEvent *)event phase:(const char *)phase;
@end

@implementation NativePixelView

- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (void)dealloc {
  if (_presentedImage) CGImageRelease(_presentedImage);
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.hostTrackingArea) [self removeTrackingArea:self.hostTrackingArea];
  self.hostTrackingArea = [[NSTrackingArea alloc]
      initWithRect:NSZeroRect
           options:NSTrackingMouseMoved | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect
             owner:self
          userInfo:nil];
  [self addTrackingArea:self.hostTrackingArea];
}

- (void)replacePresentedImage:(CGImageRef)image {
  if (image) CGImageRetain(image);
  if (_presentedImage) CGImageRelease(_presentedImage);
  _presentedImage = image;
  [self setNeedsDisplay:YES];
}

- (void)drawRect:(NSRect)dirtyRect {
  [super drawRect:dirtyRect];
  CGContextRef context = NSGraphicsContext.currentContext.CGContext;
  CGContextSetRGBFillColor(context, 0.08, 0.08, 0.09, 1.0);
  CGContextFillRect(context, NSRectToCGRect(self.bounds));
  if (!_presentedImage) return;
  CGContextSaveGState(context);
  CGContextSetInterpolationQuality(context, kCGInterpolationNone);
  CGContextTranslateCTM(context, 0, NSHeight(self.bounds));
  CGContextScaleCTM(context, 1, -1);
  CGContextDrawImage(context, NSMakeRect(0, 0, NSWidth(self.bounds), NSHeight(self.bounds)),
                     _presentedImage);
  CGContextRestoreGState(context);
}

- (PointerValue)pointerValue:(NSEvent *)event phase:(const char *)phase {
  NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  PointerValue value;
  value.phase = phase;
  value.x = point.x;
  value.y = point.y;
  value.button = static_cast<int>(event.buttonNumber);
  value.modifiers = static_cast<uint64_t>(event.modifierFlags);
  return value;
}

- (void)mouseMoved:(NSEvent *)event {
  QueuePointer(self.hostState, [self pointerValue:event phase:"move"]);
}
- (void)mouseDragged:(NSEvent *)event { [self mouseMoved:event]; }
- (void)rightMouseDragged:(NSEvent *)event { [self mouseMoved:event]; }
- (void)otherMouseDragged:(NSEvent *)event { [self mouseMoved:event]; }
- (void)mouseDown:(NSEvent *)event {
  [self.window makeFirstResponder:self];
  QueuePointer(self.hostState, [self pointerValue:event phase:"down"]);
}
- (void)rightMouseDown:(NSEvent *)event { [self mouseDown:event]; }
- (void)otherMouseDown:(NSEvent *)event { [self mouseDown:event]; }
- (void)mouseUp:(NSEvent *)event {
  QueuePointer(self.hostState, [self pointerValue:event phase:"up"]);
}
- (void)rightMouseUp:(NSEvent *)event { [self mouseUp:event]; }
- (void)otherMouseUp:(NSEvent *)event { [self mouseUp:event]; }

- (void)keyDown:(NSEvent *)event {
  KeyValue value;
  value.phase = "down";
  value.key = event.charactersIgnoringModifiers.UTF8String ?: "";
  value.keyCode = event.keyCode;
  value.repeat = event.isARepeat;
  value.modifiers = static_cast<uint64_t>(event.modifierFlags);
  QueueKey(self.hostState, std::move(value));
}

- (void)keyUp:(NSEvent *)event {
  KeyValue value;
  value.phase = "up";
  value.key = event.charactersIgnoringModifiers.UTF8String ?: "";
  value.keyCode = event.keyCode;
  value.repeat = event.isARepeat;
  value.modifiers = static_cast<uint64_t>(event.modifierFlags);
  QueueKey(self.hostState, std::move(value));
}

@end

@interface NativeWindowDelegate : NSObject <NSWindowDelegate>
@property(nonatomic, assign) HostState *hostState;
@end

@implementation NativeWindowDelegate
- (void)windowDidResize:(NSNotification *)notification { QueueViewport(self.hostState); }
- (void)windowDidChangeBackingProperties:(NSNotification *)notification {
  QueueViewport(self.hostState);
}
- (void)windowDidBecomeKey:(NSNotification *)notification { QueueFocus(self.hostState, true); }
- (void)windowDidResignKey:(NSNotification *)notification { QueueFocus(self.hostState, false); }
- (BOOL)windowShouldClose:(NSWindow *)sender {
  HostState *state = self.hostState;
  if (!state || state->disposed) return YES;
  if (state->allowClose) return YES;
  state->closeRequested = true;
  return NO;
}
- (void)windowWillClose:(NSNotification *)notification {
  HostState *state = self.hostState;
  if (!state || state->disposed) return;
  state->closedPending = true;
}
@end

CVReturn DisplayLinkCallback(CVDisplayLinkRef displayLink,
                             const CVTimeStamp *now,
                             const CVTimeStamp *outputTime,
                             CVOptionFlags flagsIn,
                             CVOptionFlags *flagsOut,
                             void *userInfo) {
  std::lock_guard<std::mutex> lock(displayRegistryMutex);
  uint64_t token = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(userInfo));
  auto found = displayRegistry.find(token);
  if (found == displayRegistry.end()) return kCVReturnSuccess;
  DisplayLinkContext *context = found->second;
  if (context->stopping.load(std::memory_order_acquire)) {
    context->callbacksAfterStop.fetch_add(1, std::memory_order_relaxed);
  } else {
    context->frameHostTime.store(outputTime ? outputTime->hostTime : 0,
                                 std::memory_order_relaxed);
    context->framePending.store(true, std::memory_order_release);
  }
  return kCVReturnSuccess;
}

void Throw(napi_env env, const char *code, const char *message) {
  napi_throw_error(env, code, message);
}

bool OnMainThread(napi_env env) {
  if ([NSThread isMainThread]) return true;
  Throw(env, "ERR_NATIVE_HOST_THREAD", "AppKit operation was not called on the main thread");
  return false;
}

bool Check(napi_env env, napi_status status, const char *operation) {
  if (status == napi_ok) return true;
  Throw(env, "ERR_NATIVE_HOST_NAPI", operation);
  return false;
}

napi_value Undefined(napi_env env) {
  napi_value value;
  napi_get_undefined(env, &value);
  return value;
}

void SetString(napi_env env, napi_value object, const char *name, const std::string &text) {
  napi_value value;
  napi_create_string_utf8(env, text.c_str(), text.size(), &value);
  napi_set_named_property(env, object, name, value);
}

void SetString(napi_env env, napi_value object, const char *name, const char *text) {
  SetString(env, object, name, std::string(text));
}

void SetNumber(napi_env env, napi_value object, const char *name, double number) {
  napi_value value;
  napi_create_double(env, number, &value);
  napi_set_named_property(env, object, name, value);
}

void SetBool(napi_env env, napi_value object, const char *name, bool boolean) {
  napi_value value;
  napi_get_boolean(env, boolean, &value);
  napi_set_named_property(env, object, name, value);
}

bool GetBoolOption(napi_env env, napi_value options, const char *name, bool fallback) {
  bool has = false;
  if (napi_has_named_property(env, options, name, &has) != napi_ok || !has) return fallback;
  napi_value value;
  bool result = fallback;
  if (napi_get_named_property(env, options, name, &value) == napi_ok)
    napi_get_value_bool(env, value, &result);
  return result;
}

double GetNumberOption(napi_env env, napi_value options, const char *name, double fallback) {
  bool has = false;
  if (napi_has_named_property(env, options, name, &has) != napi_ok || !has) return fallback;
  napi_value value;
  double result = fallback;
  if (napi_get_named_property(env, options, name, &value) == napi_ok)
    napi_get_value_double(env, value, &result);
  return result;
}

std::string GetStringOption(napi_env env, napi_value options, const char *name,
                            const char *fallback) {
  bool has = false;
  if (napi_has_named_property(env, options, name, &has) != napi_ok || !has) return fallback;
  napi_value value;
  size_t length = 0;
  if (napi_get_named_property(env, options, name, &value) != napi_ok ||
      napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok)
    return fallback;
  std::string result(length, '\0');
  napi_get_value_string_utf8(env, value, result.data(), length + 1, &length);
  return result;
}

HostState *Unwrap(napi_env env, napi_callback_info info, napi_value *self = nullptr,
                  size_t *argcOut = nullptr, napi_value *argv = nullptr,
                  size_t argvCapacity = 0) {
  size_t argc = argvCapacity;
  napi_value receiver;
  if (!Check(env, napi_get_cb_info(env, info, &argc, argv, &receiver, nullptr),
             "Could not read native host call"))
    return nullptr;
  HostState *state = nullptr;
  if (!Check(env, napi_unwrap(env, receiver, reinterpret_cast<void **>(&state)),
             "Could not unwrap native host"))
    return nullptr;
  if (self) *self = receiver;
  if (argcOut) *argcOut = argc;
  return state;
}

void StopDisplayLink(HostState *state) {
  if (!state->display) return;
  state->display->stopping.store(true, std::memory_order_release);
  if (state->displayLink) {
    CVDisplayLinkStop(state->displayLink);
    {
      // A callback holds this same mutex for every context access. Erasing while
      // holding it drains an in-flight callback and makes any callback that
      // enters later a no-op, independent of undocumented stop/join behavior.
      std::lock_guard<std::mutex> lock(displayRegistryMutex);
      displayRegistry.erase(state->displayToken);
    }
    state->callbacksAfterStop =
        state->display->callbacksAfterStop.load(std::memory_order_acquire);
    CVDisplayLinkRelease(state->displayLink);
    state->displayLink = nullptr;
    state->displayToken = 0;
  }
  delete state->display;
  state->display = nullptr;
}

void DisposeState(HostState *state) {
  if (!state || state->disposed) return;
  state->disposed = true;
  StopDisplayLink(state);
  if (state->delegate) state->delegate.hostState = nullptr;
  if (state->view) {
    state->view.hostState = nullptr;
    [state->view replacePresentedImage:nil];
  }
  if (state->window) {
    state->window.delegate = nil;
    [state->window orderOut:nil];
    [state->window close];
  }
  state->window = nil;
  state->view = nil;
  state->delegate = nil;
  state->discrete.clear();
  state->viewportPending = false;
  state->focusPending = false;
  state->closeRequested = false;
  state->closedPending = false;
}

void FinalizeHost(napi_env env, void *data, void *hint) {
  auto *state = static_cast<HostState *>(data);
  if (state->disposed) {
    delete state;
  } else if ([NSThread isMainThread]) {
    DisposeState(state);
    delete state;
  } else {
    // Never block a GC/finalizer thread on the main queue: the main thread may
    // itself be waiting for GC or runtime shutdown. Ownership moves into this
    // block. Explicit dispose remains the required, synchronously verified path.
    dispatch_async(dispatch_get_main_queue(), ^{
      DisposeState(state);
      delete state;
    });
  }
}

void PumpAppKit() {
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:kMaximumPumpMilliseconds / 1000.0];
  for (NSUInteger count = 0; count < kMaximumAppKitEventsPerPoll; count++) {
    if ([deadline timeIntervalSinceNow] <= 0) break;
    NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny
                                        untilDate:[NSDate distantPast]
                                           inMode:NSDefaultRunLoopMode
                                          dequeue:YES];
    if (!event) break;
    [NSApp sendEvent:event];
  }
  [NSApp updateWindows];
}

napi_value Status(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  napi_value result;
  napi_create_object(env, &result);
  SetBool(env, result, "mainThread", [NSThread isMainThread]);
  SetBool(env, result, "disposed", state->disposed);
  SetBool(env, result, "visible", !state->disposed && state->window.isVisible);
  SetNumber(env, result, "presentedFrames", static_cast<double>(state->presentedFrames));
  SetNumber(env, result, "droppedDiscreteEvents", static_cast<double>(state->droppedDiscrete));
  SetNumber(env, result, "displayCallbacksAfterStop",
            static_cast<double>(state->callbacksAfterStop));
  return result;
}

napi_value Poll(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  napi_value result;
  napi_create_array(env, &result);
  if (state->disposed) return result;
  PumpAppKit();
  uint32_t index = 0;
  auto append = [&](napi_value event) { napi_set_element(env, result, index++, event); };
  if (state->viewportPending && state->window && state->view) {
    state->viewportPending = false;
    NSRect points = state->view.bounds;
    NSRect pixels = [state->view convertRectToBacking:points];
    napi_value event;
    napi_create_object(env, &event);
    SetString(env, event, "type", "viewport");
    SetNumber(env, event, "width", points.size.width);
    SetNumber(env, event, "height", points.size.height);
    SetNumber(env, event, "pixelWidth", pixels.size.width);
    SetNumber(env, event, "pixelHeight", pixels.size.height);
    SetNumber(env, event, "scale", state->window.backingScaleFactor);
    append(event);
  }
  if (state->focusPending) {
    state->focusPending = false;
    napi_value event;
    napi_create_object(env, &event);
    SetString(env, event, "type", "focus");
    SetBool(env, event, "focused", state->focused);
    append(event);
  }
  while (!state->discrete.empty()) {
    DiscreteValue value = std::move(state->discrete.front());
    state->discrete.pop_front();
    napi_value event;
    napi_create_object(env, &event);
    if (value.kind == DiscreteKind::Pointer) {
      SetString(env, event, "type", "pointer");
      SetString(env, event, "phase", value.pointer.phase);
      SetNumber(env, event, "x", value.pointer.x);
      SetNumber(env, event, "y", value.pointer.y);
      SetNumber(env, event, "button", value.pointer.button);
      SetNumber(env, event, "modifiers", static_cast<double>(value.pointer.modifiers));
    } else {
      SetString(env, event, "type", "key");
      SetString(env, event, "phase", value.key.phase);
      SetString(env, event, "key", value.key.key);
      SetNumber(env, event, "keyCode", value.key.keyCode);
      SetBool(env, event, "repeat", value.key.repeat);
      SetNumber(env, event, "modifiers", static_cast<double>(value.key.modifiers));
    }
    append(event);
  }
  if (state->inputLossPending) {
    state->inputLossPending = false;
    napi_value event;
    napi_create_object(env, &event);
    SetString(env, event, "type", "input-loss");
    SetNumber(env, event, "dropped", static_cast<double>(state->droppedDiscrete));
    append(event);
  }
  if (state->closeRequested) {
    state->closeRequested = false;
    napi_value event;
    napi_create_object(env, &event);
    SetString(env, event, "type", "close-request");
    append(event);
  }
  if (state->closedPending) {
    state->closedPending = false;
    napi_value event;
    napi_create_object(env, &event);
    SetString(env, event, "type", "closed");
    append(event);
  }
  if (state->display &&
      state->display->framePending.exchange(false, std::memory_order_acq_rel)) {
    uint64_t hostTime = state->display->frameHostTime.load(std::memory_order_relaxed);
    napi_value event;
    napi_create_object(env, &event);
    SetString(env, event, "type", "frame-due");
    SetNumber(env, event, "timestampMs",
              hostTime ? (static_cast<double>(hostTime) / CVGetHostClockFrequency()) * 1000.0
                       : 0.0);
    append(event);
  }
  return result;
}

napi_value Resize(napi_env env, napi_callback_info info) {
  napi_value argv[2];
  size_t argc = 0;
  HostState *state = Unwrap(env, info, nullptr, &argc, argv, 2);
  if (!state || !OnMainThread(env)) return nullptr;
  if (state->disposed || !state->window) {
    Throw(env, "ERR_NATIVE_HOST_DISPOSED", "Cannot resize a disposed native host");
    return nullptr;
  }
  if (argc != 2) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "resize(width, height) requires two numbers");
    return nullptr;
  }
  double width = 0, height = 0;
  if (napi_get_value_double(env, argv[0], &width) != napi_ok ||
      napi_get_value_double(env, argv[1], &height) != napi_ok || !std::isfinite(width) ||
      !std::isfinite(height) || width < 64 || height < 64 ||
      width > 8192 || height > 8192) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "resize dimensions must be finite values in [64, 8192]");
    return nullptr;
  }
  [state->window setContentSize:NSMakeSize(width, height)];
  QueueViewport(state);
  return Undefined(env);
}

napi_value RequestClose(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  if (!state->disposed && state->window) [state->window performClose:nil];
  return Undefined(env);
}

napi_value AcceptClose(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  if (!state->disposed && state->window) {
    state->allowClose = true;
    [state->window close];
  }
  return Undefined(env);
}

void ReleaseProviderBytes(void *info, const void *data, size_t size) {
  std::free(const_cast<void *>(data));
}

napi_value PresentBgra(napi_env env, napi_callback_info info) {
  napi_value argv[4];
  size_t argc = 0;
  HostState *state = Unwrap(env, info, nullptr, &argc, argv, 4);
  if (!state || !OnMainThread(env)) return nullptr;
  if (state->disposed || !state->view) {
    Throw(env, "ERR_NATIVE_HOST_DISPOSED", "Cannot present to a disposed native host");
    return nullptr;
  }
  if (argc != 4) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT",
          "presentBgra(bytes, width, height, rowBytes) requires four arguments");
    return nullptr;
  }
  bool typed = false;
  napi_is_typedarray(env, argv[0], &typed);
  if (!typed) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "presentBgra bytes must be a Uint8Array");
    return nullptr;
  }
  napi_typedarray_type type;
  size_t byteLength = 0, byteOffset = 0;
  void *bytes = nullptr;
  napi_value arrayBuffer;
  napi_get_typedarray_info(env, argv[0], &type, &byteLength, &bytes, &arrayBuffer, &byteOffset);
  if (type != napi_uint8_array && type != napi_uint8_clamped_array) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "presentBgra bytes must be 8-bit elements");
    return nullptr;
  }
  double widthValue = 0, heightValue = 0, rowBytesValue = 0;
  if (napi_get_value_double(env, argv[1], &widthValue) != napi_ok ||
      napi_get_value_double(env, argv[2], &heightValue) != napi_ok ||
      napi_get_value_double(env, argv[3], &rowBytesValue) != napi_ok ||
      !std::isfinite(widthValue) || !std::isfinite(heightValue) ||
      !std::isfinite(rowBytesValue) || std::trunc(widthValue) != widthValue ||
      std::trunc(heightValue) != heightValue || std::trunc(rowBytesValue) != rowBytesValue ||
      widthValue < 1 || heightValue < 1 || rowBytesValue < 1 ||
      widthValue > std::numeric_limits<uint32_t>::max() ||
      heightValue > std::numeric_limits<uint32_t>::max() ||
      rowBytesValue > std::numeric_limits<uint32_t>::max()) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "Invalid BGRA dimensions");
    return nullptr;
  }
  uint32_t width = static_cast<uint32_t>(widthValue);
  uint32_t height = static_cast<uint32_t>(heightValue);
  uint32_t rowBytes = static_cast<uint32_t>(rowBytesValue);
  if (width > std::numeric_limits<uint32_t>::max() / 4 || rowBytes < width * 4 ||
      height > std::numeric_limits<size_t>::max() / rowBytes) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "BGRA size arithmetic overflow or short row");
    return nullptr;
  }
  size_t required = static_cast<size_t>(height) * rowBytes;
  if (required > byteLength) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "BGRA view is shorter than rowBytes * height");
    return nullptr;
  }
  void *copy = std::malloc(required);
  if (!copy) {
    Throw(env, "ERR_NATIVE_HOST_ALLOCATION", "Could not copy BGRA presentation bytes");
    return nullptr;
  }
  std::memcpy(copy, bytes, required);
  CGDataProviderRef provider = CGDataProviderCreateWithData(nullptr, copy, required,
                                                            ReleaseProviderBytes);
  CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
  CGImageRef image = provider && colorSpace
                         ? CGImageCreate(width, height, 8, 32, rowBytes, colorSpace,
                                         static_cast<CGBitmapInfo>(
                                             kCGBitmapByteOrder32Little |
                                             static_cast<uint32_t>(kCGImageAlphaPremultipliedFirst)),
                                         provider, nullptr, false, kCGRenderingIntentDefault)
                         : nullptr;
  if (colorSpace) CGColorSpaceRelease(colorSpace);
  if (provider) CGDataProviderRelease(provider);
  if (!image) {
    if (!provider) std::free(copy);
    Throw(env, "ERR_NATIVE_HOST_ALLOCATION", "Could not create BGRA image");
    return nullptr;
  }
  [state->view replacePresentedImage:image];
  CGImageRelease(image);
  state->presentedFrames++;
  return Undefined(env);
}

napi_value CaptureViewPng(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  if (state->disposed || !state->view) {
    Throw(env, "ERR_NATIVE_HOST_DISPOSED", "Cannot capture a disposed native host view");
    return nullptr;
  }
  PumpAppKit();
  [state->view displayIfNeeded];
  NSRect bounds = state->view.bounds;
  NSBitmapImageRep *bitmap = [state->view bitmapImageRepForCachingDisplayInRect:bounds];
  if (!bitmap) {
    Throw(env, "ERR_NATIVE_HOST_CAPTURE", "Could not allocate native view bitmap");
    return nullptr;
  }
  [state->view cacheDisplayInRect:bounds toBitmapImageRep:bitmap];
  NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
  if (!png) {
    Throw(env, "ERR_NATIVE_HOST_CAPTURE", "Could not encode native view bitmap as PNG");
    return nullptr;
  }
  napi_value result;
  if (!Check(env, napi_create_buffer_copy(env, png.length, png.bytes, nullptr, &result),
             "Could not copy native view PNG"))
    return nullptr;
  return result;
}

napi_value Dispose(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  DisposeState(state);
  return Undefined(env);
}

napi_value CreateWindow(napi_env env, napi_callback_info info) {
  if (!OnMainThread(env)) return nullptr;
  napi_value argv[1];
  size_t argc = 1;
  napi_value receiver;
  if (!Check(env, napi_get_cb_info(env, info, &argc, argv, &receiver, nullptr),
             "Could not read native window options"))
    return nullptr;
  napi_value options = argc ? argv[0] : receiver;
  if (argc && GetBoolOption(env, options, "simulateCreateFailure", false)) {
    Throw(env, "ERR_NATIVE_HOST_CREATE_INJECTED", "Injected native window creation failure");
    return nullptr;
  }
  double width = argc ? GetNumberOption(env, options, "width", 640) : 640;
  double height = argc ? GetNumberOption(env, options, "height", 480) : 480;
  if (!std::isfinite(width) || !std::isfinite(height) || width < 64 || height < 64 ||
      width > 8192 || height > 8192) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "Window dimensions must be finite values in [64, 8192]");
    return nullptr;
  }
  auto *state = new HostState();
  state->display = new DisplayLinkContext();
  __block NSString *creationFailure = nil;
  @try {
    NSApplication *application = [NSApplication sharedApplication];
    [application setActivationPolicy:NSApplicationActivationPolicyRegular];
    [application finishLaunching];
    NSUInteger style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                       NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    state->window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, width, height)
                                               styleMask:style
                                                 backing:NSBackingStoreBuffered
                                                   defer:NO];
    state->window.releasedWhenClosed = NO;
    state->view = [[NativePixelView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    state->delegate = [[NativeWindowDelegate alloc] init];
    state->view.hostState = state;
    state->delegate.hostState = state;
    state->window.delegate = state->delegate;
    state->window.contentView = state->view;
    std::string title = argc ? GetStringOption(env, options, "title", "Yore Native Host")
                             : "Yore Native Host";
    state->window.title = [NSString stringWithUTF8String:title.c_str()];
    [state->window center];
    [state->window makeKeyAndOrderFront:nil];
    [state->window makeFirstResponder:state->view];
    [application activateIgnoringOtherApps:YES];
    state->viewportPending = true;
    state->focusPending = true;
    state->focused = state->window.isKeyWindow;
  } @catch (NSException *exception) {
    creationFailure = exception.reason ?: @"AppKit creation failed";
  }
  if (creationFailure) {
    DisposeState(state);
    delete state;
    Throw(env, "ERR_NATIVE_HOST_CREATE", creationFailure.UTF8String);
    return nullptr;
  }
  CVReturn created = CVDisplayLinkCreateWithActiveCGDisplays(&state->displayLink);
  state->displayToken = nextDisplayToken.fetch_add(1, std::memory_order_relaxed);
  if (state->displayToken == 0) {
    DisposeState(state);
    delete state;
    Throw(env, "ERR_NATIVE_HOST_CREATE", "Display callback correlation exhausted");
    return nullptr;
  }
  if (created != kCVReturnSuccess || !state->displayLink ||
      CVDisplayLinkSetOutputCallback(
          state->displayLink, DisplayLinkCallback,
          reinterpret_cast<void *>(static_cast<uintptr_t>(state->displayToken))) !=
          kCVReturnSuccess) {
    DisposeState(state);
    delete state;
    Throw(env, "ERR_NATIVE_HOST_CREATE", "CoreVideo display link creation failed");
    return nullptr;
  }
  {
    std::lock_guard<std::mutex> lock(displayRegistryMutex);
    displayRegistry.emplace(state->displayToken, state->display);
  }
  if (CVDisplayLinkStart(state->displayLink) != kCVReturnSuccess) {
    DisposeState(state);
    delete state;
    Throw(env, "ERR_NATIVE_HOST_CREATE", "CoreVideo display link start failed");
    return nullptr;
  }
  napi_value object;
  if (!Check(env, napi_create_object(env, &object), "Could not allocate native host object")) {
    DisposeState(state);
    delete state;
    return nullptr;
  }
  napi_property_descriptor methods[] = {
      {"status", nullptr, Status, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"poll", nullptr, Poll, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"resize", nullptr, Resize, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"requestClose", nullptr, RequestClose, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"acceptClose", nullptr, AcceptClose, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"presentBgra", nullptr, PresentBgra, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"captureViewPng", nullptr, CaptureViewPng, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"dispose", nullptr, Dispose, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (!Check(env,
             napi_define_properties(env, object, sizeof(methods) / sizeof(methods[0]), methods),
             "Could not define native host operations")) {
    DisposeState(state);
    delete state;
    return nullptr;
  }
  if (!Check(env, napi_wrap(env, object, state, FinalizeHost, nullptr, nullptr),
             "Could not attach native host state")) {
    DisposeState(state);
    delete state;
    return nullptr;
  }
  return object;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor descriptor = {"createWindow", nullptr, CreateWindow, nullptr, nullptr,
                                         nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &descriptor);
  return exports;
}
