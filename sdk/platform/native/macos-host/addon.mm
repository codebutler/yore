#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>

#include <node_api.h>

#include <fcntl.h>
#include <unistd.h>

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
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

constexpr size_t kMaximumDiscreteEvents = 256;
constexpr size_t kMaximumLifecycleEvents = 256;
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
struct EnvLifecycleState;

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
  bool syntheticWindowDragPending = false;
  bool syntheticPerformWindowDragCallEntered = false;
  bool syntheticPerformWindowDragCallExited = false;
  uint64_t windowResizeCount = 0;
  uint64_t droppedDiscrete = 0;
  uint64_t presentedFrames = 0;
  uint64_t callbacksAfterStop = 0;
  bool jsFinalized = false;
  bool cleanupHookVisited = false;
  bool explicitDisposeRecorded = false;
  uint64_t lifecycleId = 0;
  EnvLifecycleState *owner = nullptr;
  __strong NSAccessibilityElement *accessibilityProbe = nil;
};

struct EnvLifecycleState {
  std::atomic<uint64_t> references{1};
  std::mutex mutex;
  std::mutex evidenceMutex;
  std::unordered_set<HostState *> hosts;
  std::vector<std::string> ordering;
  std::string shutdownEvidencePath;
  uint64_t nextHostId = 1;
  uint64_t created = 0;
  uint64_t explicitDisposals = 0;
  uint64_t finalizedOnMain = 0;
  uint64_t finalizedOffMain = 0;
  uint64_t finalizerCallbacksCompleted = 0;
  uint64_t drainedFinalizers = 0;
  uint64_t cleanupHookCalls = 0;
  uint64_t cleanupHookHosts = 0;
  uint64_t cleanupHookDisposals = 0;
  uint64_t cleanupHookFinalizedDeletes = 0;
  uint64_t finalizersAfterCleanup = 0;
  uint64_t evidenceWrites = 0;
  uint64_t evidenceWriteFailures = 0;
  uint64_t lifecycleEventsDiscarded = 0;
  bool cleanupHookMainThread = false;
  bool cleanupHookRan = false;
};

void RetainEnv(EnvLifecycleState *state) {
  state->references.fetch_add(1, std::memory_order_relaxed);
}

void ReleaseEnv(EnvLifecycleState *state) {
  if (state->references.fetch_sub(1, std::memory_order_acq_rel) == 1) delete state;
}

void RecordLifecycleLocked(EnvLifecycleState *state, std::string event) {
  if (state->ordering.size() == kMaximumLifecycleEvents) {
    state->ordering.erase(state->ordering.begin());
    state->lifecycleEventsDiscarded++;
  }
  state->ordering.push_back(std::move(event));
}

std::string JsonEscape(const std::string &value) {
  std::string result;
  result.reserve(value.size() + 8);
  for (unsigned char character : value) {
    switch (character) {
      case '"':
        result += "\\\"";
        break;
      case '\\':
        result += "\\\\";
        break;
      case '\n':
        result += "\\n";
        break;
      case '\r':
        result += "\\r";
        break;
      case '\t':
        result += "\\t";
        break;
      default:
        if (character >= 0x20) result += static_cast<char>(character);
    }
  }
  return result;
}

std::string LifecycleEvidenceLocked(EnvLifecycleState *state) {
  std::ostringstream json;
  json << "{\n  \"schema\": 1,\n"
       << "  \"cleanupHookRan\": " << (state->cleanupHookRan ? "true" : "false") << ",\n"
       << "  \"cleanupHookMainThread\": "
       << (state->cleanupHookMainThread ? "true" : "false") << ",\n"
       << "  \"activeHostRecords\": " << state->hosts.size() << ",\n"
       << "  \"created\": " << state->created << ",\n"
       << "  \"explicitDisposals\": " << state->explicitDisposals << ",\n"
       << "  \"finalizedOnMain\": " << state->finalizedOnMain << ",\n"
       << "  \"finalizedOffMain\": " << state->finalizedOffMain << ",\n"
       << "  \"finalizerCallbacksPublished\": "
       << (state->finalizedOnMain + state->finalizedOffMain) << ",\n"
       << "  \"finalizerCallbacksCompleted\": " << state->finalizerCallbacksCompleted << ",\n"
       << "  \"drainedFinalizers\": " << state->drainedFinalizers << ",\n"
       << "  \"cleanupHookCalls\": " << state->cleanupHookCalls << ",\n"
       << "  \"cleanupHookHosts\": " << state->cleanupHookHosts << ",\n"
       << "  \"cleanupHookDisposals\": " << state->cleanupHookDisposals << ",\n"
       << "  \"cleanupHookFinalizedDeletes\": " << state->cleanupHookFinalizedDeletes << ",\n"
       << "  \"finalizersAfterCleanup\": " << state->finalizersAfterCleanup << ",\n"
       << "  \"lifecycleEventsDiscarded\": " << state->lifecycleEventsDiscarded << ",\n"
       << "  \"ordering\": [";
  for (size_t index = 0; index < state->ordering.size(); index++) {
    if (index) json << ",";
    json << "\n    \"" << JsonEscape(state->ordering[index]) << "\"";
  }
  if (!state->ordering.empty()) json << "\n  ";
  json << "]\n}\n";
  return json.str();
}

bool WriteAll(int descriptor, const std::string &contents) {
  size_t offset = 0;
  while (offset < contents.size()) {
    ssize_t written = write(descriptor, contents.data() + offset, contents.size() - offset);
    if (written <= 0) return false;
    offset += static_cast<size_t>(written);
  }
  return fsync(descriptor) == 0;
}

void WriteLifecycleEvidence(EnvLifecycleState *state) {
  std::lock_guard<std::mutex> evidenceLock(state->evidenceMutex);
  std::string path;
  std::string contents;
  {
    std::lock_guard<std::mutex> lock(state->mutex);
    path = state->shutdownEvidencePath;
    if (path.empty()) return;
    contents = LifecycleEvidenceLocked(state);
  }
  int descriptor = open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  bool success = descriptor >= 0 && WriteAll(descriptor, contents);
  if (descriptor >= 0) close(descriptor);
  std::lock_guard<std::mutex> lock(state->mutex);
  if (success)
    state->evidenceWrites++;
  else
    state->evidenceWriteFailures++;
}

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

@interface NativePixelView : NSView <NSTextInputClient>
@property(nonatomic, assign) HostState *hostState;
@property(nonatomic, assign) CGImageRef presentedImage;
@property(nonatomic, strong) NSTrackingArea *hostTrackingArea;
@property(nonatomic, strong) NSMutableAttributedString *probeText;
@property(nonatomic, assign) NSRange probeSelectedRange;
@property(nonatomic, assign) NSRange probeMarkedRange;
- (void)replacePresentedImage:(CGImageRef)image;
- (PointerValue)pointerValue:(NSEvent *)event phase:(const char *)phase;
@end

@implementation NativePixelView

- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (NSMutableAttributedString *)mutableProbeText {
  if (!self.probeText) self.probeText = [[NSMutableAttributedString alloc] initWithString:@""];
  return self.probeText;
}

- (NSAttributedString *)attributedProbeValue:(id)value {
  if ([value isKindOfClass:[NSAttributedString class]]) return value;
  NSString *string = [value isKindOfClass:[NSString class]] ? value : [value description];
  return [[NSAttributedString alloc] initWithString:string ?: @""];
}

- (NSRange)boundedReplacementRange:(NSRange)proposed {
  NSUInteger length = self.mutableProbeText.length;
  NSRange candidate = proposed.location == NSNotFound ? self.probeSelectedRange : proposed;
  if (candidate.location == NSNotFound || candidate.location > length) return NSMakeRange(length, 0);
  if (candidate.length > length - candidate.location)
    candidate.length = length - candidate.location;
  return candidate;
}

- (void)insertText:(id)value replacementRange:(NSRange)replacementRange {
  NSAttributedString *text = [self attributedProbeValue:value];
  NSRange range = [self boundedReplacementRange:replacementRange];
  [self.mutableProbeText replaceCharactersInRange:range withAttributedString:text];
  self.probeSelectedRange = NSMakeRange(range.location + text.length, 0);
  self.probeMarkedRange = NSMakeRange(NSNotFound, 0);
}

- (void)setMarkedText:(id)value
        selectedRange:(NSRange)selectedRange
      replacementRange:(NSRange)replacementRange {
  NSAttributedString *text = [self attributedProbeValue:value];
  NSRange range = [self boundedReplacementRange:replacementRange];
  [self.mutableProbeText replaceCharactersInRange:range withAttributedString:text];
  self.probeMarkedRange = NSMakeRange(range.location, text.length);
  NSUInteger selectedLocation = std::min(selectedRange.location, text.length);
  NSUInteger selectedLength = std::min(selectedRange.length, text.length - selectedLocation);
  self.probeSelectedRange =
      NSMakeRange(range.location + selectedLocation, selectedLength);
}

- (void)unmarkText { self.probeMarkedRange = NSMakeRange(NSNotFound, 0); }
- (NSRange)selectedRange { return self.probeSelectedRange; }
- (NSRange)markedRange { return self.probeMarkedRange; }
- (BOOL)hasMarkedText { return self.probeMarkedRange.location != NSNotFound; }

- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range
                                                actualRange:(NSRangePointer)actualRange {
  NSUInteger length = self.mutableProbeText.length;
  if (range.location == NSNotFound || range.location > length) return nil;
  NSRange bounded = NSMakeRange(range.location, std::min(range.length, length - range.location));
  if (actualRange) *actualRange = bounded;
  return [self.mutableProbeText attributedSubstringFromRange:bounded];
}

- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText { return @[]; }

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actualRange {
  if (actualRange) *actualRange = NSMakeRange(self.probeSelectedRange.location, 0);
  NSRect caret = NSMakeRect(0, 0, 1, std::max<CGFloat>(1, NSHeight(self.bounds)));
  NSRect windowRect = [self convertRect:caret toView:nil];
  return self.window ? [self.window convertRectToScreen:windowRect] : NSZeroRect;
}

- (NSUInteger)characterIndexForPoint:(NSPoint)point {
  return self.probeSelectedRange.location == NSNotFound ? 0 : self.probeSelectedRange.location;
}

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
  if (self.hostState && self.hostState->syntheticWindowDragPending) {
    self.hostState->syntheticWindowDragPending = false;
    self.hostState->syntheticPerformWindowDragCallEntered = true;
    [self.window performWindowDragWithEvent:event];
    self.hostState->syntheticPerformWindowDragCallExited = true;
    return;
  }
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
- (void)windowDidResize:(NSNotification *)notification {
  if (self.hostState) self.hostState->windowResizeCount++;
  QueueViewport(self.hostState);
}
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
  state->syntheticWindowDragPending = false;
  state->accessibilityProbe = nil;
}

void FinalizeHost(napi_env env, void *data, void *hint) {
  auto *state = static_cast<HostState *>(data);
  EnvLifecycleState *owner = state->owner;
  // Publishing jsFinalized permits a concurrent main-thread drain to delete the
  // HostState and release its owner reference. This temporary reference keeps
  // the per-environment registry alive until the callback itself is finished.
  RetainEnv(owner);
  bool mainThread = [NSThread isMainThread];
  bool deleteNow = false;
  {
    std::lock_guard<std::mutex> lock(owner->mutex);
    state->jsFinalized = true;
    if (mainThread)
      owner->finalizedOnMain++;
    else
      owner->finalizedOffMain++;
    if (owner->cleanupHookRan) owner->finalizersAfterCleanup++;
    RecordLifecycleLocked(
        owner, std::string(mainThread ? "finalizer-main:" : "finalizer-off-main:") +
                   std::to_string(state->lifecycleId));
    if (mainThread || state->disposed) {
      owner->hosts.erase(state);
      deleteNow = true;
    }
  }
  if (!deleteNow) {
    // The per-environment registry retains the record until a main-thread drain
    // or environment cleanup hook can retire AppKit resources. No dispatch to a
    // potentially blocked/shutting-down main queue is required.
    {
      std::lock_guard<std::mutex> lock(owner->mutex);
      owner->finalizerCallbacksCompleted++;
    }
    WriteLifecycleEvidence(owner);
    ReleaseEnv(owner);
    return;
  }
  if (!state->disposed) DisposeState(state);
  {
    std::lock_guard<std::mutex> lock(owner->mutex);
    owner->finalizerCallbacksCompleted++;
  }
  WriteLifecycleEvidence(owner);
  delete state;
  ReleaseEnv(owner);
  ReleaseEnv(owner);
}

void EnvironmentCleanup(void *data) {
  auto *owner = static_cast<EnvLifecycleState *>(data);
  bool mainThread = [NSThread isMainThread];
  std::vector<HostState *> finalized;
  {
    std::lock_guard<std::mutex> lock(owner->mutex);
    owner->cleanupHookCalls++;
    owner->cleanupHookRan = true;
    owner->cleanupHookMainThread = mainThread;
    owner->cleanupHookHosts += owner->hosts.size();
    RecordLifecycleLocked(owner,
                          mainThread ? "cleanup-start-main" : "cleanup-start-off-main");
    for (auto iterator = owner->hosts.begin(); iterator != owner->hosts.end();) {
      HostState *state = *iterator;
      state->cleanupHookVisited = true;
      if (mainThread && !state->disposed) {
        DisposeState(state);
        owner->cleanupHookDisposals++;
        RecordLifecycleLocked(owner, "cleanup-dispose:" + std::to_string(state->lifecycleId));
      }
      if (mainThread && state->jsFinalized) {
        finalized.push_back(state);
        iterator = owner->hosts.erase(iterator);
        owner->cleanupHookFinalizedDeletes++;
        RecordLifecycleLocked(owner,
                              "cleanup-delete-finalized:" +
                                  std::to_string(state->lifecycleId));
      } else {
        ++iterator;
      }
    }
    RecordLifecycleLocked(owner, mainThread ? "cleanup-end-main" : "cleanup-end-off-main");
  }
  WriteLifecycleEvidence(owner);
  for (HostState *state : finalized) {
    delete state;
    ReleaseEnv(owner);
  }
  ReleaseEnv(owner);
}

EnvLifecycleState *CallbackLifecycle(napi_env env, napi_callback_info info) {
  void *data = nullptr;
  if (!Check(env, napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data),
             "Could not read native lifecycle call"))
    return nullptr;
  return static_cast<EnvLifecycleState *>(data);
}

napi_value LifecycleDiagnostics(napi_env env, napi_callback_info info) {
  EnvLifecycleState *owner = CallbackLifecycle(env, info);
  if (!owner) return nullptr;
  napi_value result;
  if (!Check(env, napi_create_object(env, &result), "Could not allocate lifecycle diagnostics"))
    return nullptr;
  std::lock_guard<std::mutex> lock(owner->mutex);
  SetNumber(env, result, "activeHostRecords", static_cast<double>(owner->hosts.size()));
  SetNumber(env, result, "created", static_cast<double>(owner->created));
  SetNumber(env, result, "explicitDisposals", static_cast<double>(owner->explicitDisposals));
  SetNumber(env, result, "finalizedOnMain", static_cast<double>(owner->finalizedOnMain));
  SetNumber(env, result, "finalizedOffMain", static_cast<double>(owner->finalizedOffMain));
  SetNumber(env, result, "finalizerCallbacksPublished",
            static_cast<double>(owner->finalizedOnMain + owner->finalizedOffMain));
  SetNumber(env, result, "finalizerCallbacksCompleted",
            static_cast<double>(owner->finalizerCallbacksCompleted));
  SetNumber(env, result, "drainedFinalizers", static_cast<double>(owner->drainedFinalizers));
  SetNumber(env, result, "lifecycleEventsDiscarded",
            static_cast<double>(owner->lifecycleEventsDiscarded));
  SetNumber(env, result, "cleanupHookCalls", static_cast<double>(owner->cleanupHookCalls));
  SetBool(env, result, "cleanupHookRan", owner->cleanupHookRan);
  napi_value ordering;
  if (!Check(env, napi_create_array_with_length(env, owner->ordering.size(), &ordering),
             "Could not allocate lifecycle ordering"))
    return nullptr;
  for (uint32_t index = 0; index < owner->ordering.size(); index++) {
    napi_value value;
    if (!Check(env,
               napi_create_string_utf8(env, owner->ordering[index].c_str(), NAPI_AUTO_LENGTH, &value),
               "Could not allocate lifecycle ordering value") ||
        !Check(env, napi_set_element(env, ordering, index, value),
               "Could not store lifecycle ordering value"))
      return nullptr;
  }
  if (!Check(env, napi_set_named_property(env, result, "ordering", ordering),
             "Could not store lifecycle ordering"))
    return nullptr;
  return result;
}

napi_value DrainFinalizedHosts(napi_env env, napi_callback_info info) {
  EnvLifecycleState *owner = CallbackLifecycle(env, info);
  if (!owner || !OnMainThread(env)) return nullptr;
  std::vector<HostState *> finalized;
  {
    std::lock_guard<std::mutex> lock(owner->mutex);
    for (auto iterator = owner->hosts.begin(); iterator != owner->hosts.end();) {
      HostState *state = *iterator;
      if (!state->jsFinalized) {
        ++iterator;
        continue;
      }
      finalized.push_back(state);
      iterator = owner->hosts.erase(iterator);
      owner->drainedFinalizers++;
      RecordLifecycleLocked(owner, "drain-finalized:" + std::to_string(state->lifecycleId));
    }
  }
  for (HostState *state : finalized) {
    DisposeState(state);
    delete state;
    ReleaseEnv(owner);
  }
  WriteLifecycleEvidence(owner);
  napi_value result;
  if (!Check(env, napi_create_uint32(env, static_cast<uint32_t>(finalized.size()), &result),
             "Could not allocate finalized-host count"))
    return nullptr;
  return result;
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
  SetBool(env, result, "syntheticPerformWindowDragCallEntered",
          state->syntheticPerformWindowDragCallEntered);
  SetBool(env, result, "syntheticPerformWindowDragCallExited",
          state->syntheticPerformWindowDragCallExited);
  SetNumber(env, result, "windowResizeCount", static_cast<double>(state->windowResizeCount));
  if (!state->disposed && state->window) {
    SetNumber(env, result, "windowX", state->window.frame.origin.x);
    SetNumber(env, result, "windowY", state->window.frame.origin.y);
  }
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

napi_value ArmSyntheticWindowDragTracking(napi_env env, napi_callback_info info) {
  napi_value argv[1];
  size_t argc = 0;
  HostState *state = Unwrap(env, info, nullptr, &argc, argv, 1);
  if (!state || !OnMainThread(env)) return nullptr;
  if (state->disposed || !state->window) {
    Throw(env, "ERR_NATIVE_HOST_DISPOSED", "Cannot probe tracking on a disposed native host");
    return nullptr;
  }
  double holdMilliseconds = 350;
  if (argc == 1 &&
      (napi_get_value_double(env, argv[0], &holdMilliseconds) != napi_ok ||
       !std::isfinite(holdMilliseconds) || holdMilliseconds < 50 ||
       holdMilliseconds > 2000)) {
    Throw(env, "ERR_NATIVE_HOST_ARGUMENT", "Tracking hold must be in [50, 2000] milliseconds");
    return nullptr;
  }
  NSPoint viewPoint = NSMakePoint(NSMidX(state->view.bounds), NSMidY(state->view.bounds));
  NSPoint windowPoint = [state->view convertPoint:viewPoint toView:nil];
  NSPoint endPoint = NSMakePoint(windowPoint.x + 48, windowPoint.y + 36);
  NSInteger windowNumber = state->window.windowNumber;
  NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
  NSEvent *down = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown
                                     location:windowPoint
                                modifierFlags:0
                                    timestamp:now
                                 windowNumber:windowNumber
                                      context:nil
                                  eventNumber:1
                                   clickCount:1
                                     pressure:1.0];
  NSEvent *drag = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged
                                     location:endPoint
                                modifierFlags:0
                                    timestamp:now + holdMilliseconds / 1000.0
                                 windowNumber:windowNumber
                                      context:nil
                                  eventNumber:2
                                   clickCount:1
                                     pressure:1.0];
  NSEvent *up = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp
                                   location:endPoint
                              modifierFlags:0
                                  timestamp:now + holdMilliseconds / 1000.0
                               windowNumber:windowNumber
                                    context:nil
                                eventNumber:3
                                 clickCount:1
                                   pressure:0.0];
  if (!down || !drag || !up) {
    Throw(env, "ERR_NATIVE_HOST_ALLOCATION", "Could not allocate internal tracking events");
    return nullptr;
  }
  state->syntheticWindowDragPending = true;
  state->syntheticPerformWindowDragCallEntered = false;
  state->syntheticPerformWindowDragCallExited = false;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,
                               static_cast<int64_t>(holdMilliseconds * NSEC_PER_MSEC)),
                 dispatch_get_main_queue(), ^{
    [NSApp postEvent:drag atStart:NO];
    [NSApp postEvent:up atStart:NO];
  });
  [NSApp postEvent:down atStart:NO];
  napi_value result;
  if (!Check(env, napi_create_object(env, &result), "Could not allocate tracking probe result"))
    return nullptr;
  SetString(env, result, "classification", "native-synthetic");
  SetString(env, result, "injection", "NSEvent/NSApp-postEvent");
  SetNumber(env, result, "holdMilliseconds", holdMilliseconds);
  return result;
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

napi_value ProbeNativeCapabilities(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  if (state->disposed || !state->view || !state->window) {
    Throw(env, "ERR_NATIVE_HOST_DISPOSED", "Cannot probe a disposed native host view");
    return nullptr;
  }
  [state->view setAccessibilityElement:YES];
  [state->view setAccessibilityRole:NSAccessibilityGroupRole];
  [state->view setAccessibilityLabel:@"Yore native retained UI probe"];
  if (!state->accessibilityProbe) {
    state->accessibilityProbe = [NSAccessibilityElement
        accessibilityElementWithRole:NSAccessibilityButtonRole
                                 frame:NSMakeRect(8, 8, 120, 28)
                                 label:@"Yore probe control"
                                parent:state->view];
    state->accessibilityProbe.accessibilityFrameInParentSpace = NSMakeRect(8, 8, 120, 28);
  }
  [state->view setAccessibilityChildren:@[ state->accessibilityProbe ]];
  BOOL responderAccepted = [state->window makeFirstResponder:state->view];
  NSArray *publishedChildren =
      NSAccessibilityUnignoredChildren(state->view.accessibilityChildren ?: @[]);
  BOOL childPublished = [publishedChildren containsObject:state->accessibilityProbe];
  BOOL parentPublished = state->accessibilityProbe.accessibilityParent == state->view;
  napi_value result;
  if (!Check(env, napi_create_object(env, &result), "Could not allocate native capability result"))
    return nullptr;
  SetBool(env, result, "firstResponderAccepted", responderAccepted);
  SetBool(env, result, "isFirstResponder", state->window.firstResponder == state->view);
  SetBool(env, result, "textInputClientConformance",
          [state->view conformsToProtocol:@protocol(NSTextInputClient)]);
  SetBool(env, result, "textInputContextAvailable", state->view.inputContext != nil);
  SetBool(env, result, "accessibilityViewElement", state->view.isAccessibilityElement);
  SetBool(env, result, "accessibilityChildPublished", childPublished);
  SetBool(env, result, "accessibilityParentPublished", parentPublished);
  SetNumber(env, result, "accessibilityChildCount", publishedChildren.count);
  SetString(env, result, "accessibilityChildRole",
            state->accessibilityProbe.accessibilityRole.UTF8String ?: "");
  SetString(env, result, "accessibilityChildLabel",
            state->accessibilityProbe.accessibilityLabel.UTF8String ?: "");
  SetString(env, result, "classification", "native-structural-probe");
  return result;
}

napi_value Dispose(napi_env env, napi_callback_info info) {
  HostState *state = Unwrap(env, info);
  if (!state || !OnMainThread(env)) return nullptr;
  if (!state->explicitDisposeRecorded) {
    std::lock_guard<std::mutex> lock(state->owner->mutex);
    if (!state->explicitDisposeRecorded) {
      state->explicitDisposeRecorded = true;
      state->owner->explicitDisposals++;
      RecordLifecycleLocked(state->owner,
                            "explicit-dispose:" + std::to_string(state->lifecycleId));
    }
  }
  DisposeState(state);
  return Undefined(env);
}

napi_value CreateWindow(napi_env env, napi_callback_info info) {
  if (!OnMainThread(env)) return nullptr;
  napi_value argv[1];
  size_t argc = 1;
  napi_value receiver;
  void *callbackData = nullptr;
  if (!Check(env, napi_get_cb_info(env, info, &argc, argv, &receiver, &callbackData),
             "Could not read native window options"))
    return nullptr;
  auto *owner = static_cast<EnvLifecycleState *>(callbackData);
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
  std::string evidencePath = argc ? GetStringOption(env, options, "shutdownEvidencePath", "") : "";
  if (!evidencePath.empty()) {
    if (evidencePath.rfind("/private/tmp/", 0) != 0 || evidencePath.size() > 1024) {
      Throw(env, "ERR_NATIVE_HOST_ARGUMENT",
            "shutdownEvidencePath must be an absolute path beneath /private/tmp");
      return nullptr;
    }
    std::lock_guard<std::mutex> lock(owner->mutex);
    if (!owner->shutdownEvidencePath.empty() && owner->shutdownEvidencePath != evidencePath) {
      Throw(env, "ERR_NATIVE_HOST_ARGUMENT",
            "A native environment may write only one shutdown evidence path");
      return nullptr;
    }
    owner->shutdownEvidencePath = evidencePath;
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
    state->view.probeSelectedRange = NSMakeRange(0, 0);
    state->view.probeMarkedRange = NSMakeRange(NSNotFound, 0);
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
      {"armSyntheticWindowDragTracking", nullptr, ArmSyntheticWindowDragTracking, nullptr, nullptr,
       nullptr, napi_default, nullptr},
      {"presentBgra", nullptr, PresentBgra, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"captureViewPng", nullptr, CaptureViewPng, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"probeNativeCapabilities", nullptr, ProbeNativeCapabilities, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"dispose", nullptr, Dispose, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (!Check(env,
             napi_define_properties(env, object, sizeof(methods) / sizeof(methods[0]), methods),
             "Could not define native host operations")) {
    DisposeState(state);
    delete state;
    return nullptr;
  }
  state->owner = owner;
  RetainEnv(owner);
  {
    std::lock_guard<std::mutex> lock(owner->mutex);
    state->lifecycleId = owner->nextHostId++;
    owner->hosts.insert(state);
    owner->created++;
    RecordLifecycleLocked(owner, "create:" + std::to_string(state->lifecycleId));
  }
  if (!Check(env, napi_wrap(env, object, state, FinalizeHost, nullptr, nullptr),
             "Could not attach native host state")) {
    {
      std::lock_guard<std::mutex> lock(owner->mutex);
      owner->hosts.erase(state);
      RecordLifecycleLocked(owner, "wrap-failed:" + std::to_string(state->lifecycleId));
    }
    DisposeState(state);
    delete state;
    ReleaseEnv(owner);
    return nullptr;
  }
  return object;
}

NAPI_MODULE_INIT() {
  auto *lifecycle = new EnvLifecycleState();
  if (napi_add_env_cleanup_hook(env, EnvironmentCleanup, lifecycle) != napi_ok) {
    delete lifecycle;
    Throw(env, "ERR_NATIVE_HOST_NAPI", "Could not register native environment cleanup hook");
    return nullptr;
  }
  napi_property_descriptor descriptors[] = {
      {"createWindow", nullptr, CreateWindow, nullptr, nullptr, nullptr, napi_default, lifecycle},
      {"lifecycleDiagnostics", nullptr, LifecycleDiagnostics, nullptr, nullptr, nullptr,
       napi_default, lifecycle},
      {"drainFinalizedHosts", nullptr, DrainFinalizedHosts, nullptr, nullptr, nullptr, napi_default,
       lifecycle},
  };
  if (napi_define_properties(env, exports, sizeof(descriptors) / sizeof(descriptors[0]),
                             descriptors) != napi_ok) {
    Throw(env, "ERR_NATIVE_HOST_NAPI", "Could not define native host module operations");
    return nullptr;
  }
  return exports;
}
