#include "abi.h"
#import "file-drag.h"

extern "C" {
bool yore_input_normalize_sdl_modifiers(uint16_t modifiers, uint32_t *semanticModifiers);
uint16_t yore_input_sdl_key_location(uint32_t scancode);
bool yore_input_normalize_sdl_pinch(double scale, double *normalizedDeltaY);
}
#import "file-receive.h"
#import "print.h"
#import "../macos/file-panels.h"
#import "../macos/menu-bar.h"
#import "text-accessibility.h"
#import "accessibility-tree.h"
#include "include/gpu/ganesh/GrBackendSurface.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendContext.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSurface.h"
#include "include/gpu/ganesh/mtl/GrMtlDirectContext.h"
#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import <QuartzCore/CATransaction.h>
#include <SDL3/SDL.h>
#include <SDL3/SDL_metal.h>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <cstring>
#include <string>
#include <deque>
#include <cstdio>
#include <cstdlib>
#include <unordered_map>
using namespace yore::skia;
namespace {
// Whether a host draws into the persistent output texture (MetalHost::
// outputMode) when ys_host_create's flags do not say. Chosen by measurement:
// docs/perf/2026-11-skia-output-damage.md, "Output damage Task 9".
constexpr bool kOutputTextureDefault = true;
// YORE_NATIVE_RESIZE_TRACE=1: a timeline of each window resize on stderr
// (`[native-resize]`, CACurrentMediaTime ms): when the host saw the new size,
// when the Core Animation transaction carrying the layer's new bounds was
// committed, every pump (a pump runs the run loop, which commits pending
// transactions), and each present with the drawable's size and when it
// reached the screen. Shows whether a resized window was shown with an old,
// scaled drawable.
const bool kResizeTrace = std::getenv("YORE_NATIVE_RESIZE_TRACE") != nullptr;
double traceNowMs() { return CACurrentMediaTime() * 1000; }
struct Event {
  std::array<double, 16> values{};
  std::string text;
};
struct Timing {
  uint32_t frame = 0;
  std::atomic<double> presented{0};
  std::atomic<bool> reported{false};
};
struct Presented {
  uint32_t frame;
  double submitted;
  double submittedMedia; // CACurrentMediaTime() at commit, seconds
  id<MTLCommandBuffer> command;
  id<CAMetalDrawable> drawable;
};
// GPU spans of the command buffers Skia commits, recorded by their completed
// handlers on Metal's notification thread (YoreTimedCommandQueue below).
// One Skia command buffer's GPU span, with the CPU time it was created
// (host clock seconds throughout).
struct SkiaSpan {
  double created, start, end;
};
struct GpuSpanLog {
  std::mutex mutex;
  std::vector<SkiaSpan> spans;
  void add(const SkiaSpan &span) {
    std::lock_guard<std::mutex> lock(mutex);
    if (spans.size() >= 4096) spans.erase(spans.begin(), spans.begin() + 1024);
    spans.push_back(span);
  }
};
// One presented frame's GPU bounds, measured once its present buffer's
// completed handler has run. Metal guarantees one queue's buffers execute in
// commit order, not that their completed handlers have all run by then: a
// Skia buffer's handler may still be pending, so its span can arrive after
// its frame was measured (GpuAttribution counts it in the next frame).
struct GpuFrame {
  uint32_t frame;
  id<MTLCommandBuffer> marker, present;
  double flushedMedia; // CACurrentMediaTime() after Skia's final submit, s
  double committedMedia; // CACurrentMediaTime() just before the present's commit, s
  std::shared_ptr<std::atomic<bool>> done;
};
// What poll() reports per frame, ms; see `ys_host_gpu_frames`.
struct GpuFrameTiming {
  uint32_t frame;
  double frameMs, busyMs, idleGapMs, tailMs;
  uint32_t buffers, lateSpans;
};
using Span = std::pair<double, double>; // GPUStartTime, GPUEndTime (s)
double unionLength(std::vector<Span> spans) {
  std::sort(spans.begin(), spans.end());
  double total = 0, from = 0, to = 0;
  bool open = false;
  for (auto &span : spans) {
    if (span.second <= span.first) continue;
    if (!open || span.first > to) {
      if (open) total += to - from;
      from = span.first;
      to = span.second;
      open = true;
    } else
      to = std::max(to, span.second);
  }
  return open ? total + (to - from) : total;
}
// Assigns Skia's command-buffer spans to presented frames, all host-clock
// seconds in, ms out (see MetalHost's GPU-time comment). Pure: the host feeds
// it spans and measured frames in arrival order; `ys_gpu_time_replay` feeds
// it scripted ones for tests.
//
// A Skia buffer belongs to the first frame whose present was committed after
// the buffer was created. Ganesh records into one current buffer, created on
// first use after its previous submit and committed at the next flush, which
// comes before that frame's present. Neither GPU start nor GPU end order
// identifies a frame's buffers: the GPU starts a later-committed Skia buffer
// before an empty marker (~5% of frames), and with two frames in flight the
// second frame's drawing finishes before the first frame's present does.
struct GpuAttribution {
  std::vector<SkiaSpan> spans; // arrived, not yet counted
  // CPU time the last measured frame's present was committed. A frame dropped
  // unmeasured (an errored buffer, GpuFrame overflow, or a frame `measure`
  // refuses) leaves it older, so the dropped frame's spans were created after
  // it and count in the next measured frame as that frame's own (inside
  // spans, in `buffers`), not as late ones.
  double lastCommitted = 0;
  // The last measured frame's last GPU end (its buffers and present). A
  // buffer's GPU span starts when the GPU takes it and includes waiting
  // behind earlier buffers still running, so the next frame's spans are
  // clipped to start no sooner: queueing behind the previous frame is not
  // this frame's work, and nothing is counted in two frames.
  double lastBusyEnd = 0;
  bool trace = false;
  void add(const SkiaSpan &span) {
    if (spans.size() >= 4096) spans.erase(spans.begin(), spans.begin() + 1024);
    spans.push_back(span);
  }
  bool measure(uint32_t frame, double markerStart, double markerEnd, double presentStart,
               double presentEnd, double flushed, double committed, GpuFrameTiming &out) {
    if (!(presentEnd > 0)) return false;
    // This frame's spans were created since the previous measured present's
    // commit. One created before it belonged to an earlier frame but completed
    // after that frame was measured: LATE, counted here (in busy, and in
    // lateSpans), never lost.
    std::vector<Span> inside, late;
    for (auto &span : spans)
      if (span.created < committed)
        (span.created >= lastCommitted ? inside : late).emplace_back(span.start, span.end);
    // The window opens at the marker, or at the frame's first buffer if the
    // GPU started that sooner, but not before the previous frame's GPU work
    // ended, and closes when its present ends.
    double begin = markerStart;
    for (auto &span : inside) begin = std::min(begin, span.first);
    begin = std::max(begin, lastBusyEnd);
    // No window (no marker timestamp, or a present that ended before the
    // previous frame's work did): not measured, and nothing is consumed, so
    // its spans stay for the next measured frame as that frame's own.
    if (!(begin > 0 && presentEnd >= begin)) return false;
    spans.erase(std::remove_if(spans.begin(), spans.end(),
                               [&](auto &span) { return span.created < committed; }),
                spans.end());
    lastCommitted = committed;
    double busyEnd = presentEnd;
    for (auto &span : inside) busyEnd = std::max(busyEnd, span.second);
    lastBusyEnd = busyEnd;
    const uint32_t buffers = inside.size();
    if (trace && (!buffers || late.size() || markerStart > begin))
      std::fprintf(stderr,
                   "[native-gpu-time] frame=%u buffers=%u late=%zu marker %+.3f..%+.3fms present "
                   "%+.3f..%+.3fms flushed %+.3fms (from the window's start)\n",
                   frame, buffers, late.size(), (markerStart - begin) * 1000,
                   (markerEnd - begin) * 1000, (presentStart - begin) * 1000,
                   (presentEnd - begin) * 1000, (flushed - begin) * 1000);
    inside.emplace_back(presentStart, presentEnd);
    for (auto &span : inside) span.first = std::max(span.first, begin);
    const double windowBusy = unionLength(inside);
    double lateBusy = 0;
    // A late span outside this window adds its own time; one overlapping the
    // window adds only the part the window's own spans do not cover. Late
    // spans are NOT clipped to the window (or to lastBusyEnd): a late span ran
    // (one queue, commit order) before its own frame's present ended, so it
    // lies before this window, and its time was counted nowhere (its frame
    // read it as idle). Clipping would lose it. So busyMs may exceed frameMs,
    // only when lateSpans > 0 and by at most the late spans' union; idleGapMs
    // uses the in-window busy alone.
    if (!late.empty()) {
      auto all = inside;
      all.insert(all.end(), late.begin(), late.end());
      lateBusy = unionLength(all) - windowBusy;
    }
    out = {frame,
           (presentEnd - begin) * 1000,
           (windowBusy + lateBusy) * 1000,
           std::max(0.0, (presentEnd - begin) - windowBusy) * 1000,
           std::max(0.0, presentEnd - std::max(begin, flushed)) * 1000,
           buffers,
           uint32_t(late.size())};
    return true;
  }
};
} // namespace
// Skia's Ganesh backend takes every command buffer it commits from the queue
// in its backend context, so handing it this forwarding wrapper puts a
// completed handler on each one: their GPUStartTime/GPUEndTime are what Metal
// exposes of Skia's own GPU work (Ganesh/Metal has no GPU timer of its own).
// Everything but command-buffer creation goes to the real queue.
@interface YoreTimedCommandQueue : NSProxy
- (instancetype)initWithQueue:(id<MTLCommandQueue>)queue
                          log:(std::shared_ptr<GpuSpanLog>)log;
@end
@implementation YoreTimedCommandQueue {
  id<MTLCommandQueue> _queue;
  std::shared_ptr<GpuSpanLog> _log;
}
- (instancetype)initWithQueue:(id<MTLCommandQueue>)queue
                          log:(std::shared_ptr<GpuSpanLog>)log {
  _queue = queue;
  _log = std::move(log);
  return self;
}
- (id<MTLCommandBuffer>)timed:(id<MTLCommandBuffer>)buffer {
  if (!buffer) return nil;
  auto log = _log;
  const double created = CACurrentMediaTime();
  [buffer addCompletedHandler:^(id<MTLCommandBuffer> done) {
    log->add({created, done.GPUStartTime, done.GPUEndTime});
  }];
  return buffer;
}
- (id<MTLCommandBuffer>)commandBuffer {
  return [self timed:[_queue commandBuffer]];
}
- (id<MTLCommandBuffer>)commandBufferWithUnretainedReferences {
  return [self timed:[_queue commandBufferWithUnretainedReferences]];
}
- (id<MTLCommandBuffer>)commandBufferWithDescriptor:(MTLCommandBufferDescriptor *)descriptor {
  return [self timed:[_queue commandBufferWithDescriptor:descriptor]];
}
- (id)forwardingTargetForSelector:(SEL)selector {
  return _queue;
}
- (NSMethodSignature *)methodSignatureForSelector:(SEL)selector {
  return [(NSObject *)_queue methodSignatureForSelector:selector];
}
- (void)forwardInvocation:(NSInvocation *)invocation {
  [invocation invokeWithTarget:_queue];
}
- (BOOL)respondsToSelector:(SEL)selector {
  return [_queue respondsToSelector:selector];
}
- (BOOL)conformsToProtocol:(Protocol *)protocol {
  return [_queue conformsToProtocol:protocol];
}
@end
// The process's quit Apple Event (the Dock's Quit, logout, restart, shut
// down, `tell application … to quit`): suspended, not answered, and queued
// to the live app as an app-wide terminate request (event 37), so the app
// can ask about its unsaved documents and answer with ys_app_reply_terminate.
// AppKit's own route (applicationShouldTerminate: and NSTerminateLater) runs
// a modal loop inside -terminate: until the answer; the app's code that
// answers runs on this thread between event polls, so it would never run.
// Installed once per process, after SDL_Init (which installs AppKit's own).
@interface YoreQuitEvents : NSObject
+ (void)install;
- (void)quit:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply;
@end
namespace {
struct MetalHost;
// One per process: SDL, the Metal device and queue, the Skia context every
// window draws with, the GPU-time instrument and the one event queue. Each
// window (MetalHost) holds its app, so the app ends with its last window or
// handle. Events are routed to their window by SDL window ID and carry its
// handle in values[15]; app-wide events (quit, gamepads) carry 0.
struct MetalApp : Object {
  bool initialized = false;
  // A resize the app asks for (ys_window_set_rect, ys_host_resize) holds the
  // window's new bounds in an explicit Core Animation transaction until the
  // window presents a frame drawn at the new size, and that frame presents in
  // the same transaction (CAMetalLayer.presentsWithTransaction). Without it a
  // pump commits the new bounds at once and the screen shows the previous
  // drawable scaled to them until the new frame arrives a frame or two later
  // (measured: a third of the frames of a driven resize were scaled). A hold
  // lasts at most kResizeHoldSeconds: a window that does not present in time
  // lets its bounds go alone. One transaction for every window (they nest on
  // the one main thread), committed when the last held window presents.
  //
  // The expiry is checked by pump() and by every geometry read (poll,
  // present, a resize), and a run-loop timer in the common modes lets the
  // hold go even when no JavaScript runs: AppKit's nested tracking loops (a
  // live resize, an open menu) spin the run loop in NSEventTrackingRunLoopMode
  // and never return to pump(), and an open transaction would keep every
  // layer change they make off the screen.
  static constexpr double kResizeHoldSeconds = 0.1;
  // Held windows, each with whether it has presented its new size.
  std::vector<std::pair<MetalHost *, bool>> resizeHolders;
  double resizeHeldSince = 0;
  bool resizeHeld = false;
  CFRunLoopTimerRef resizeTimer = nullptr;
  void holdResize(MetalHost *host);
  // Lets an expired hold go (see kResizeHoldSeconds).
  void expireResize();
  // Whether `host` is held and has not presented its new size yet.
  bool resizeWaitsFor(const MetalHost *host) const;
  // `host` presented (or gave up presenting) its new size: commits the
  // transaction once no held window is left.
  void releaseResize(MetalHost *host);
  void releaseAllResizes();
  // A held window closing: it leaves the hold (its bounds no longer matter).
  void forgetResize(MetalHost *host);
  // ys_app_create / ys_host_create failure stage (tests): 2 and 4 apply to
  // each window the app makes, 5 gives every window its test hooks.
  int failStage = 0;
  bool testHooks = false;
  id<MTLDevice> device = nil;
  id<MTLCommandQueue> queue = nil;
  // Skia's view of `queue` (YoreTimedCommandQueue). The marker and present
  // buffers come from `queue` itself, so the span log holds Skia's only.
  id skiaQueue = nil;
  // ys_host_create / ys_app_create flags 1 (bit 0; ffi.ts sets it when the process has
  // YORE_SKIA_GPU_TIME=1 at window creation): Skia gets the timing wrapper, each
  // frame commits a marker and its present is tracked. Off, Skia draws on the
  // raw queue and no frame is measured. The queue is the app's: with several
  // windows their frames share one attribution.
  bool gpuTime = false;
  std::shared_ptr<GpuSpanLog> spans = std::make_shared<GpuSpanLog>();
  GpuAttribution attribution;
  std::deque<GpuFrame> gpuPending;
  std::deque<GpuFrameTiming> gpuTimings;
  GpuFrameTiming gpuLast{};
  uint32_t gpuTimed = 0;
  sk_sp<GrDirectContext> context;
  std::deque<Event> events;
  std::unordered_map<SDL_JoystickID, SDL_Gamepad *> gamepads;
  // The pointer cursor (ys_app_cursor): system cursors made once each, and
  // the one image cursor shown now, with its pixels.
  std::unordered_map<int, SDL_Cursor *> systemCursors;
  SDL_Cursor *imageCursor = nullptr;
  SDL_Surface *imageSurface = nullptr;
  std::vector<uint8_t> imagePixels;
  // Live windows by SDL window ID; a window leaves as it is destroyed.
  std::unordered_map<SDL_WindowID, MetalHost *> windows;
  double eventClockOffset = 0;
  // GPU time of a frame (GPU-drag-idle Task 1), host clock seconds in, ms out.
  // A frame's Skia buffers are those created since the previous measured
  // present's commit and before its own (GpuAttribution). Its GPU window
  // opens at its marker (an empty blit buffer committed at acquire) or at its
  // first Skia buffer if the GPU started that sooner, never before the
  // previous frame's GPU work ended (spans are clipped there too: a span
  // includes queueing behind earlier work), and closes when its present ends. GPU-timeline stamps include time the GPU spent on
  // other work while a buffer ran (other processes, the previous frame), so
  // busy is an upper bound on the frame's own work.
  //  frameMs: the window. Includes the time the GPU sat idle while the CPU
  //    composed the frame.
  //  busyMs: the union of the GPU spans of the frame's Skia buffers and its
  //    present buffer (clipped to the window), plus any late span's
  //    (lateSpans, unclipped: see GpuAttribution::measure, so busy may exceed
  //    the window only when lateSpans > 0). Excludes idle between buffers; a
  //    stall inside a buffer counts as busy.
  //  idleGapMs: frameMs less the in-window busy time: the GPU waiting on the CPU.
  //  tailMs: present GPUEndTime - max(window start, CPU time after Skia's
  //    final submit). GPU work left after the CPU was done, plus launch
  //    latency: the part not hidden behind CPU work. Needs no wrapper.
  // Opt-in: YORE_SKIA_GPU_TIME=1 in the JS environment when the window is
  // created (ffi.ts passes it as a create flag; the native baseline script
  // and the GPU-time tests set it); production frames use the raw queue. YORE_SKIA_GPU_TIME_TRACE=1 also logs (`[native-gpu-time]`)
  // each frame that had no Skia buffer or a late span, or whose marker
  // started after the window opened.
  const bool gpuTrace = std::getenv("YORE_SKIA_GPU_TIME_TRACE") != nullptr;
  void measureGpu() {
    if (!gpuTime) return;
    attribution.trace = gpuTrace;
    while (!gpuPending.empty() && gpuPending.front().done->load()) {
      auto f = std::move(gpuPending.front());
      gpuPending.pop_front();
      {
        // Every span that has arrived, including any that completed after
        // the frame it belongs to was measured.
        std::lock_guard<std::mutex> lock(spans->mutex);
        for (auto &span : spans->spans) attribution.add(span);
        spans->spans.clear();
      }
      if (f.marker.status != MTLCommandBufferStatusCompleted ||
          f.present.status != MTLCommandBufferStatusCompleted)
        continue; // an errored buffer has no meaningful times
      GpuFrameTiming timing;
      if (!attribution.measure(f.frame, f.marker.GPUStartTime, f.marker.GPUEndTime,
                               f.present.GPUStartTime, f.present.GPUEndTime, f.flushedMedia,
                               f.committedMedia, timing))
        continue;
      gpuLast = timing;
      ++gpuTimed;
      if (gpuTimings.size() >= 256) gpuTimings.pop_front();
      gpuTimings.push_back(timing);
    }
  }
  void push(Event event) {
    require(events.size() < 8192, "native input queue overflow");
    events.push_back(std::move(event));
  }
  // Drops what is still queued for a window that is going away.
  void purge(uint32_t window) {
    std::erase_if(events, [&](const Event &event) { return event.values[15] == window; });
  }
  void pump();
  // A many-window app (ys_app_create) answers what the system asks of the
  // app itself: what it opens (events 35, 36) and its quit (37). A
  // one-window app (ys_host_create: the desktop) keeps SDL's own: an opened
  // file is a drop of no window, and a quit is SDL's quit.
  bool systemRequests = false;
  // Quit Apple Events waiting for the app's answer (YoreQuitEvents).
  // Each with when it arrived (CACurrentMediaTime seconds): one the app
  // has not answered within `terminationTimeout` is cancelled by pump(), so
  // a logout never waits on an app that cannot answer.
  std::vector<std::pair<NSAppleEventManagerSuspensionID, double>> terminations;
  double terminationTimeout = 60;
  // The menu bar (../macos/menu-bar.mm) runs a shortcut itself: SDL's copy of
  // a key-down it took is dropped, so the key is not also the window's.
  // `menuTaken` holds the key-downs the menu bar took since the last pump
  // (each pump reads every key SDL queued for them): virtual key code and
  // modifiers, so a typed `z` read in the same pump as ⌘Z is not the one
  // dropped. The key's release still reaches the window: AppKit often sends
  // none while ⌘ is held, so waiting for it could swallow a later release.
  struct TakenKey {
    unsigned short keyCode;
    unsigned modifiers; // kTakenCommand | kTakenShift | kTakenOption | kTakenControl
  };
  enum : unsigned { kTakenCommand = 1, kTakenShift = 2, kTakenOption = 4, kTakenControl = 8 };
  std::vector<TakenKey> menuTaken;
  static unsigned takenModifiers(NSEventModifierFlags flags) {
    return ((flags & NSEventModifierFlagCommand) ? kTakenCommand : 0) |
           ((flags & NSEventModifierFlagShift) ? kTakenShift : 0) |
           ((flags & NSEventModifierFlagOption) ? kTakenOption : 0) |
           ((flags & NSEventModifierFlagControl) ? kTakenControl : 0);
  }
  static unsigned takenModifiers(SDL_Keymod mod) {
    return ((mod & SDL_KMOD_GUI) ? kTakenCommand : 0) | ((mod & SDL_KMOD_SHIFT) ? kTakenShift : 0) |
           ((mod & SDL_KMOD_ALT) ? kTakenOption : 0) | ((mod & SDL_KMOD_CTRL) ? kTakenControl : 0);
  }
  // Whether SDL's key-down is the one the menu bar took: the same key (SDL
  // swaps two codes on an ISO keyboard) with the same modifiers.
  static bool sameKey(const TakenKey &taken, const SDL_KeyboardEvent &key) {
    const bool code = key.raw == taken.keyCode ||
                      ((taken.keyCode == 10 || taken.keyCode == 50) && key.raw == 60u - taken.keyCode);
    return code && takenModifiers(key.mod) == taken.modifiers;
  }
  bool takenByMenu(const SDL_KeyboardEvent &key) {
    if (!key.down) return false;
    auto it = std::find_if(menuTaken.begin(), menuTaken.end(),
                           [&](const TakenKey &taken) { return sameKey(taken, key); });
    if (it == menuTaken.end()) return false;
    menuTaken.erase(it);
    return true;
  }
  // Answers one waiting quit event (see replyTerminate).
  static void answerTermination(NSAppleEventManagerSuspensionID suspension, bool allow) {
    NSAppleEventManager *manager = NSAppleEventManager.sharedAppleEventManager;
    if (!allow) {
      NSAppleEventDescriptor *reply = [manager replyAppleEventForSuspensionID:suspension];
      [reply setParamDescriptor:[NSAppleEventDescriptor descriptorWithInt32:userCanceledErr]
                     forKeyword:keyErrorNumber];
    }
    [manager resumeWithSuspensionID:suspension];
  }
  // Cancels the waiting quit events older than the timeout.
  void expireTerminations() {
    const double now = CACurrentMediaTime();
    std::erase_if(terminations, [&](const auto &waiting) {
      if (now - waiting.second < terminationTimeout) return false;
      fprintf(stderr,
              "[yore-skia] warning: a quit request went unanswered for %.0f s; "
              "cancelled\n",
              terminationTimeout);
      answerTermination(waiting.first, false);
      return true;
    });
  }
  // Answers every waiting quit event: allowed, or cancelled by the user
  // (userCanceledErr, which stops a logout). The number answered.
  int replyTerminate(bool allow) {
    const int answered = int(terminations.size());
    for (const auto &waiting : terminations) answerTermination(waiting.first, allow);
    terminations.clear();
    return answered;
  }
  ~MetalApp() {
    @autoreleasepool {
      // A hold still open commits (and its timer goes) with the app.
      releaseAllResizes();
      // A quit still waiting when the app goes is the app quitting.
      replyTerminate(true);
      for (auto &[id, pad] : gamepads)
        SDL_CloseGamepad(pad);
      gamepads.clear();
      if (initialized && (imageCursor || !systemCursors.empty()))
        SDL_SetCursor(SDL_GetDefaultCursor());
      if (imageCursor) SDL_DestroyCursor(imageCursor);
      if (imageSurface) SDL_DestroySurface(imageSurface);
      for (auto &[id, cursor] : systemCursors) SDL_DestroyCursor(cursor);
      systemCursors.clear();
      gpuPending.clear();
      if (context) {
        context->flushAndSubmit(GrSyncCpu::kYes);
        context->releaseResourcesAndAbandonContext();
        context.reset();
      }
      skiaQueue = nil;
      queue = nil;
      device = nil;
      if (initialized)
        SDL_Quit();
    }
  }
};
// The one live app, if any: a process has one SDL.
std::weak_ptr<MetalApp> liveApp;
// One OS window: its SDL window, Metal layer and swap chain, output texture
// and macOS peers. Draws with its app's Skia context.
struct MetalHost : Host {
  // First, so it is destroyed last: the window's members release Skia and
  // Metal objects of the app's context and device.
  std::shared_ptr<MetalApp> app;
  // This window's handle (values[15] of its events), set once it has one.
  uint32_t handle = 0;
  SDL_Window *window = nullptr;
  SDL_MetalView view = nullptr;
  YoreFileDragPeer *fileDrag = nil;
  YoreFilePromiseDestination *filePromises = nil;
  YorePrintPeer *print = nil;
  YoreTextAccessibilityPeer *textAccessibility = nil;
  YoreAccessibilityTree *accessibilityTree = nil;
  CAMetalLayer *layer = nil;
  // The app's, held here for the window's own Metal and Skia calls.
  id<MTLDevice> device = nil;
  id<MTLCommandQueue> queue = nil;
  bool gpuTime = false;
  sk_sp<GrDirectContext> context;
  // The persistent output texture (Skia output damage, Task 9). When on, a
  // frame draws into one BGRA8 texture the host keeps for the geometry
  // revision, not into the drawable: the texture keeps its pixels, so a
  // frame repaints only its damage (buffer age 1), and present copies the
  // whole texture into a fresh drawable (whose contents CAMetalLayer leaves
  // unknown). Off, a frame draws straight into the drawable (age 0, today's
  // direct path). ys_host_create flags 2 / 4 (bits 1 / 2) force it on / off; otherwise
  // kOutputTextureDefault. Its memory (4 bytes a device pixel, 11.8 MB at
  // 2048x1440) is the host's, outside every PictureBudget.
  bool outputMode = false;
  id<MTLTexture> outputTexture = nil;
  sk_sp<SkSurface> outputSurface;
  // The texture's Surface handle, the one JS wraps once and hands every
  // frame: the renderer keys its previous frame by that object. The handle
  // holds the host (shared_ptr), so the host keeps only its id; JS releases
  // it before ys_host_close.
  uint32_t output = 0, outputRevision = 0;
  // The texture holds a complete presented frame (buffer age 1). False when
  // it is new and while a present is under way.
  bool outputComplete = false;
  // Presents that found no drawable (or a stale one): the texture is right,
  // the screen is not, until the next present copies it.
  uint32_t skippedPresents = 0;
  // Test hooks (ys_host_create failure stage 5, `ys_host_test`); off on every
  // other host, so none of these is ever set in production.
  bool testHooks = false, testFailAcquire = false;
  uint32_t testDropDrawables = 0;
  // Each present's drawable copied into a shared buffer on its present
  // buffer, for `ys_host_test` op 4.
  id<MTLBuffer> testReadback = nil;
  id<MTLCommandBuffer> testReadbackCommand = nil;
  NSUInteger testReadbackWidth = 0, testReadbackHeight = 0;
  std::vector<Presented> pending;
  std::deque<std::shared_ptr<Timing>> timings;
  uint32_t revision = 1, active = 0, submitted = 0, completed = 0;
  int width = 0, height = 0, logicalWidth = 0, logicalHeight = 0;
  double lastMouseX = 0, lastMouseY = 0;
  bool hasMousePos = false;
  bool failInitialPoll = false;
  // The SDL ID this window is registered under in its app (0 until then).
  SDL_WindowID sdlId = 0;
  // Parent and children (popups, tooltips, parented windows): a child closes
  // with its parent (close()). Both lists are this app's live hosts.
  MetalHost *parentHost = nullptr;
  std::vector<MetalHost *> children;
  bool closed = false;
  // Hit regions in window points (ys_window_set_hit_regions): SDL's hit test
  // answers from them, first match wins, normal elsewhere. AppKit asks inside
  // its own tracking, so the answer is this table and nothing else.
  struct HitRegion {
    SDL_FRect rect;
    SDL_HitTestResult kind;
  };
  std::vector<HitRegion> hitRegions;
  SDL_HitTestResult hitTest(float x, float y) const {
    for (const auto &region : hitRegions) {
      const SDL_FRect &r = region.rect;
      if (x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h) return region.kind;
    }
    return SDL_HITTEST_NORMAL;
  }
  double lastPresented = 0;
  uint32_t lastPresentedFrame = 0;
  // Commit to GPUEndTime of the last completed presentation command buffer,
  // ms. It includes Skia's queued work (its own command buffers run ahead of
  // the present buffer on the same queue) AND present pacing, so it is a
  // latency, not a cost; the cost is MetalApp::measureGpu's.
  double gpuLatencyMs = 0;
  uint64_t gpuDeviceId() override { return device.registryID; }
  GrDirectContext *gpu() override { return context.get(); }
  void flush(SkSurface *surface) override {
    @autoreleasepool {
      context->flushAndSubmit(surface);
    }
  }
  // Before the app resizes this window to `w` x `h` points: hold the new
  // bounds for its next present (MetalApp::holdResize), when the size changes
  // and the window is on screen to show it.
  void holdResizeTo(int w, int h) {
    if (closed || (w == logicalWidth && h == logicalHeight)) return;
    if (SDL_GetWindowFlags(window) & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) return;
    app->holdResize(this);
  }
  void geometry() {
    require(!closed, "window closed");
    if (app) app->expireResize();
    int w = 0, h = 0, lw = 0, lh = 0;
    require(SDL_GetWindowSizeInPixels(window, &w, &h), SDL_GetError());
    require(SDL_GetWindowSize(window, &lw, &lh), SDL_GetError());
    if (w != width || h != height || lw != logicalWidth ||
        lh != logicalHeight) {
      width = w;
      height = h;
      logicalWidth = lw;
      logicalHeight = lh;
      ++revision;
      layer.drawableSize = CGSizeMake(w, h);
      if (kResizeTrace) {
        const CGRect bounds = layer.bounds;
        const double scale = layer.contentsScale;
        const uint32_t rev = revision;
        std::fprintf(stderr, "[native-resize] geometry t=%.3f rev=%u px=%dx%d layer=%.0fx%.0f\n",
                     traceNowMs(), rev, w, h, bounds.size.width * scale,
                     bounds.size.height * scale);
        [CATransaction setCompletionBlock:^{
          std::fprintf(stderr, "[native-resize] committed t=%.3f rev=%u\n", traceNowMs(), rev);
        }];
      }
    }
  }
  void poll() {
    require(!std::exchange(failInitialPoll, false),
            "injected initial poll failure");
    geometry();
    for (auto it = pending.begin(); it != pending.end();) {
      require(it->command.status != MTLCommandBufferStatusError,
              "GPU command failed");
      if (it->command.status == MTLCommandBufferStatusCompleted) {
        gpuLatencyMs = (it->command.GPUEndTime - it->submittedMedia) * 1000;
        ++completed;
        it = pending.erase(it);
      } else
        ++it;
    }
    app->measureGpu();
    for (auto it = timings.begin(); it != timings.end();) {
      // Metal reports dropped/occluded drawables too, with presentedTime=0.
      // Completion and a physical presentation timestamp are distinct facts.
      // https://developer.apple.com/documentation/metal/mtldrawable/presentedtime
      if ((*it)->reported.load()) {
        const double when = (*it)->presented.load();
        if (when > 0 && when >= lastPresented) {
          lastPresented = when;
          lastPresentedFrame = (*it)->frame;
        }
        it = timings.erase(it);
      } else
        ++it;
    }
    app->pump();
  }
  // Releases the OS window, its peers and its children's (SDL3 destroys a
  // window's popups and parented windows with it, so they go first, depth
  // first, and their handles are closed: nothing reaches a freed SDL window
  // through them). Idempotent; a closed host fails every window call.
  void close() {
    if (closed)
      return;
    closed = true;
    @autoreleasepool {
      if (app) app->forgetResize(this);
      for (MetalHost *child : std::vector<MetalHost *>(children))
        closeChild(child);
      children.clear();
      if (parentHost)
        std::erase(parentHost->children, this);
      parentHost = nullptr;
      if (app) {
        // By the ID it was registered under: a dead window has none.
        if (sdlId)
          app->windows.erase(sdlId);
        // 0 until registered: a window that failed to open queued nothing,
        // and purging 0 would drop the app-wide events.
        if (handle)
          app->purge(handle);
      }
      [accessibilityTree detach];
      accessibilityTree = nil;
      [textAccessibility detach];
      textAccessibility = nil;
      [fileDrag detach];
      fileDrag = nil;
      [filePromises detach];
      filePromises = nil;
      [print detach];
      print = nil;
      for (auto &p : pending)
        [p.command waitUntilCompleted];
      pending.clear();
      outputSurface.reset();
      // The app's context outlives this window: finish what this window
      // queued on it.
      if (context && !context->abandoned())
        context->flushAndSubmit(GrSyncCpu::kYes);
      outputTexture = nil;
      layer = nil;
      if (view)
        SDL_Metal_DestroyView(view);
      view = nullptr;
      if (window)
        SDL_DestroyWindow(window);
      window = nullptr;
    }
  }
  // Closes a child with its parent, whatever it still has out: its handle
  // goes, and a frame or surface still holding it finds it closed.
  static void closeChild(MetalHost *child) {
    child->parentHost = nullptr;
    std::shared_ptr<Object> keep;
    if (auto it = handles.find(child->handle); it != handles.end())
      keep = it->second;
    child->close();
    if (keep)
      handles.erase(child->handle);
  }
  // Moves this window under `parent` (null: none) in the child lists.
  void setParentHost(MetalHost *parent) {
    if (parentHost)
      std::erase(parentHost->children, this);
    parentHost = parent;
    if (parent)
      parent->children.push_back(this);
  }
  ~MetalHost() {
    close();
    @autoreleasepool {
      context.reset();
      queue = nil;
      device = nil;
    }
  }
};
// The SDL window an event belongs to, 0 for none. Read from the event, not
// looked up: a destroyed window's events must still name it to be dropped.
SDL_WindowID eventWindow(const SDL_Event &e) {
  switch (e.type) {
  case SDL_EVENT_MOUSE_MOTION: return e.motion.windowID;
  case SDL_EVENT_MOUSE_BUTTON_DOWN:
  case SDL_EVENT_MOUSE_BUTTON_UP: return e.button.windowID;
  case SDL_EVENT_MOUSE_WHEEL: return e.wheel.windowID;
  case SDL_EVENT_PINCH_BEGIN:
  case SDL_EVENT_PINCH_UPDATE:
  case SDL_EVENT_PINCH_END: return e.pinch.windowID;
  case SDL_EVENT_KEY_DOWN:
  case SDL_EVENT_KEY_UP: return e.key.windowID;
  case SDL_EVENT_TEXT_INPUT: return e.text.windowID;
  case SDL_EVENT_TEXT_EDITING: return e.edit.windowID;
  case SDL_EVENT_DROP_BEGIN:
  case SDL_EVENT_DROP_POSITION:
  case SDL_EVENT_DROP_FILE:
  case SDL_EVENT_DROP_COMPLETE: return e.drop.windowID;
  default:
    if (e.type >= SDL_EVENT_WINDOW_FIRST && e.type <= SDL_EVENT_WINDOW_LAST) return e.window.windowID;
    return 0;
  }
}
// Drains SDL's queue into the app's, each event under its window.
void MetalApp::holdResize(MetalHost *host) {
  if (!host->layer) return;
  // An expired hold nobody let go of yet goes first: this resize gets a
  // full hold of its own, not the rest of an old one.
  expireResize();
  if (!resizeHeld) {
    [CATransaction begin];
    resizeHeld = true;
    resizeHeldSince = CACurrentMediaTime();
    // Fires in the common modes, so inside AppKit's tracking loops too.
    // `this` outlives it: releaseAllResizes (run by ~MetalApp as well)
    // invalidates it first.
    CFRunLoopTimerContext context{0, this, nullptr, nullptr, nullptr};
    resizeTimer = CFRunLoopTimerCreate(
        kCFAllocatorDefault, CFAbsoluteTimeGetCurrent() + kResizeHoldSeconds, 0, 0, 0,
        [](CFRunLoopTimerRef, void *info) {
          auto *app = static_cast<MetalApp *>(info);
          if (kResizeTrace) std::fprintf(stderr, "[native-resize] hold timer t=%.3f\n", traceNowMs());
          app->releaseAllResizes();
        },
        &context);
    CFRunLoopAddTimer(CFRunLoopGetMain(), resizeTimer, kCFRunLoopCommonModes);
  }
  for (auto &held : resizeHolders)
    if (held.first == host) {
      held.second = false;
      return;
    }
  resizeHolders.push_back({host, false});
  host->layer.presentsWithTransaction = YES;
}
void MetalApp::releaseResize(MetalHost *host) {
  bool waiting = false;
  for (auto &held : resizeHolders) {
    if (held.first == host) held.second = true;
    if (!held.second) waiting = true;
  }
  if (!waiting) releaseAllResizes();
}
void MetalApp::forgetResize(MetalHost *host) {
  std::erase_if(resizeHolders, [&](const auto &held) { return held.first == host; });
  if (resizeHeld && std::all_of(resizeHolders.begin(), resizeHolders.end(),
                                [](const auto &held) { return held.second; }))
    releaseAllResizes();
}
bool MetalApp::resizeWaitsFor(const MetalHost *host) const {
  for (const auto &held : resizeHolders)
    if (held.first == host) return !held.second;
  return false;
}
void MetalApp::expireResize() {
  if (resizeHeld && CACurrentMediaTime() - resizeHeldSince > kResizeHoldSeconds) {
    if (kResizeTrace) std::fprintf(stderr, "[native-resize] hold expired t=%.3f\n", traceNowMs());
    releaseAllResizes();
  }
}
void MetalApp::releaseAllResizes() {
  if (resizeTimer) {
    CFRunLoopTimerInvalidate(resizeTimer);
    CFRelease(resizeTimer);
    resizeTimer = nullptr;
  }
  auto held = std::exchange(resizeHolders, {});
  if (std::exchange(resizeHeld, false)) {
    [CATransaction commit];
    if (kResizeTrace) std::fprintf(stderr, "[native-resize] released t=%.3f\n", traceNowMs());
  }
  // Off again only once committed: a second present before the commit still
  // belongs with the bounds.
  for (auto &entry : held)
    if (entry.first->layer) entry.first->layer.presentsWithTransaction = NO;
}
void MetalApp::pump() {
  if (kResizeTrace) std::fprintf(stderr, "[native-resize] pump t=%.3f\n", traceNowMs());
  expireResize();
  if (!terminations.empty()) expireTerminations();
  SDL_Event e;
  while (SDL_PollEvent(&e)) {
    Event out;
    out.values[1] = e.common.timestamp / 1e6 + eventClockOffset;
    // An event of a window this app does not know (one already destroyed)
    // is dropped; one of no window (quit, gamepads) is app-wide.
    MetalHost *target = nullptr;
    if (const SDL_WindowID id = eventWindow(e)) {
      auto it = windows.find(id);
      if (it == windows.end()) continue;
      target = it->second;
      out.values[15] = target->handle;
    }
    switch (e.type) {
    case SDL_EVENT_GAMEPAD_ADDED: {
      if (gamepads.contains(e.gdevice.which))
        continue;
      SDL_Gamepad *pad = SDL_OpenGamepad(e.gdevice.which);
      if (!pad)
        continue;
      gamepads[e.gdevice.which] = pad;
      out.values[0] = 22;
      out.values[2] = e.gdevice.which;
      break;
    }
    case SDL_EVENT_GAMEPAD_REMOVED: {
      auto pad = gamepads.find(e.gdevice.which);
      if (pad != gamepads.end()) {
        SDL_CloseGamepad(pad->second);
        gamepads.erase(pad);
      }
      out.values[0] = 23;
      out.values[2] = e.gdevice.which;
      break;
    }
    case SDL_EVENT_GAMEPAD_BUTTON_DOWN:
    case SDL_EVENT_GAMEPAD_BUTTON_UP:
      out.values[0] = 24;
      out.values[2] = e.gbutton.which;
      out.values[3] = e.gbutton.button;
      out.values[4] = e.type == SDL_EVENT_GAMEPAD_BUTTON_DOWN ? 1 : 0;
      break;
    case SDL_EVENT_GAMEPAD_AXIS_MOTION:
      out.values[0] = 25;
      out.values[2] = e.gaxis.which;
      out.values[3] = e.gaxis.axis;
      out.values[4] = e.gaxis.value;
      break;
    case SDL_EVENT_QUIT:
    case SDL_EVENT_WINDOW_CLOSE_REQUESTED:
      // Both quit; values[15] tells a window's close (its handle) from the
      // app's (0).
      out.values[0] = 1;
      break;
    case SDL_EVENT_MOUSE_MOTION:
      if (target) {
        target->lastMouseX = e.motion.x;
        target->lastMouseY = e.motion.y;
        target->hasMousePos = true;
      }
      out.values[0] = 2;
      out.values[2] = e.motion.x;
      out.values[3] = e.motion.y;
      out.values[5] = e.motion.state;
      out.values[6] = e.motion.xrel;
      out.values[7] = e.motion.yrel;
      break;
    case SDL_EVENT_MOUSE_BUTTON_DOWN:
    case SDL_EVENT_MOUSE_BUTTON_UP:
      if (target) {
        target->lastMouseX = e.button.x;
        target->lastMouseY = e.button.y;
        target->hasMousePos = true;
      }
      out.values[0] = e.type == SDL_EVENT_MOUSE_BUTTON_DOWN ? 3 : 4;
      out.values[2] = e.button.x;
      out.values[3] = e.button.y;
      out.values[4] = e.button.button;
      break;
    case SDL_EVENT_MOUSE_WHEEL:
      if (target) {
        target->lastMouseX = e.wheel.mouse_x;
        target->lastMouseY = e.wheel.mouse_y;
        target->hasMousePos = true;
      }
      out.values[0] = 5;
      out.values[2] = e.wheel.mouse_x;
      out.values[3] = e.wheel.mouse_y;
      out.values[10] = e.wheel.x;
      out.values[11] = e.wheel.y;
      break;
    case SDL_EVENT_PINCH_UPDATE: {
      if (!target) {
        if (SDL_Window *focus = SDL_GetMouseFocus()) {
          auto it = windows.find(SDL_GetWindowID(focus));
          if (it != windows.end()) target = it->second;
        }
        if (!target && windows.size() == 1) target = windows.begin()->second;
        if (!target) continue;
        out.values[15] = target->handle;
      }
      double deltaY = 0;
      if (!yore_input_normalize_sdl_pinch(e.pinch.scale, &deltaY)) continue;
      double mx = target->lastMouseX;
      double my = target->lastMouseY;
      if (!target->hasMousePos) {
        float fx = 0, fy = 0;
        if (SDL_GetMouseFocus() == target->window) {
          SDL_GetMouseState(&fx, &fy);
          mx = fx;
          my = fy;
        } else {
          int wx = 0, wy = 0;
          if (SDL_GetWindowPosition(target->window, &wx, &wy)) {
            SDL_GetGlobalMouseState(&fx, &fy);
            mx = fx - wx;
            my = fy - wy;
          } else {
            mx = 0;
            my = 0;
          }
        }
      }
      out.values[0] = 5;
      out.values[2] = mx;
      out.values[3] = my;
      out.values[10] = 0;
      out.values[11] = deltaY;
      out.values[14] = 1;
      break;
    }
    case SDL_EVENT_KEY_DOWN:
    case SDL_EVENT_KEY_UP: {
      if (systemRequests && takenByMenu(e.key)) continue;
      uint32_t modifiers = 0;
      require(
          yore_input_normalize_sdl_modifiers(e.key.mod, &modifiers),
          "unsupported SDL modifiers");
      out.values[0] = e.type == SDL_EVENT_KEY_DOWN ? 6 : 7;
      out.values[6] = e.key.key;
      out.values[7] = e.key.scancode;
      out.values[8] = modifiers;
      out.values[13] = e.key.raw;
      out.values[14] =
          uint32_t(yore_input_sdl_key_location(uint32_t(e.key.scancode)));
      out.values[9] = e.key.repeat;
      out.text = SDL_GetKeyName(e.key.key);
      break;
    }
    case SDL_EVENT_TEXT_INPUT:
      out.values[0] = 8;
      out.text = e.text.text;
      break;
    case SDL_EVENT_DROP_BEGIN:
    case SDL_EVENT_DROP_POSITION:
    case SDL_EVENT_DROP_FILE:
    case SDL_EVENT_DROP_COMPLETE:
      // A drop of no window is what the system asked the app to open: a
      // file (Finder, the Dock icon, `open -a`: SDL's application:openFile:)
      // as 35 with its absolute path, a URL (kAEGetURL) as 36 with the URL.
      // Their batch brackets carry nothing.
      if (!e.drop.windowID && systemRequests) {
        if (e.type != SDL_EVENT_DROP_FILE || !e.drop.data || !*e.drop.data)
          continue;
        out.values[0] = e.drop.data[0] == '/' ? 35 : 36;
        out.text = e.drop.data;
        break;
      }
      out.values[0] = e.type == SDL_EVENT_DROP_BEGIN ? 13 :
                      e.type == SDL_EVENT_DROP_POSITION ? 14 :
                      e.type == SDL_EVENT_DROP_FILE ? 15 : 16;
      out.values[2] = e.drop.x;
      out.values[3] = e.drop.y;
      if (e.type == SDL_EVENT_DROP_FILE && e.drop.data) out.text = e.drop.data;
      break;
    case SDL_EVENT_TEXT_EDITING:
      out.values[0] = 9;
      out.text = e.edit.text;
      out.values[13] = e.edit.start;
      out.values[14] = e.edit.length;
      break;
    case SDL_EVENT_WINDOW_FOCUS_LOST:
      out.values[0] = 10;
      break;
    case SDL_EVENT_WINDOW_FOCUS_GAINED:
      out.values[0] = 11;
      break;
    case SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED:
    case SDL_EVENT_WINDOW_RESIZED:
      out.values[0] = 12;
      break;
    // 28 moved (values 2, 3: its new screen position, points), 29 minimized,
    // 30 maximized, 31 restored, 32 shown, 33 hidden, 34 its display's scale
    // changed.
    case SDL_EVENT_WINDOW_MOVED:
      out.values[0] = 28;
      out.values[2] = e.window.data1;
      out.values[3] = e.window.data2;
      break;
    case SDL_EVENT_WINDOW_MINIMIZED:
      out.values[0] = 29;
      break;
    case SDL_EVENT_WINDOW_MAXIMIZED:
      out.values[0] = 30;
      break;
    case SDL_EVENT_WINDOW_RESTORED:
      out.values[0] = 31;
      break;
    case SDL_EVENT_WINDOW_SHOWN:
      out.values[0] = 32;
      break;
    case SDL_EVENT_WINDOW_HIDDEN:
      out.values[0] = 33;
      break;
    case SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED:
      out.values[0] = 34;
      break;
    default:
      continue;
    }
    out.values[12] = out.text.size();
    if (out.values[0] >= 2 && out.values[0] <= 5) {
      uint32_t modifiers = 0;
      require(yore_input_normalize_sdl_modifiers(SDL_GetModState(), &modifiers),
              "unsupported SDL pointer modifiers");
      out.values[8] = modifiers;
    }
    push(std::move(out));
  }
  // A key the menu bar took whose key-down SDL never queued (no window had
  // the keyboard) is not waited for.
  menuTaken.clear();
}

struct Frame : Surface {
  id<CAMetalDrawable> drawable = nil;
  id<MTLCommandBuffer> marker = nil; // committed at acquire; see measureGpu

  uint32_t revision = 0, handleId = 0;
  void end() override {
    @autoreleasepool {
      if (ended)
        return;
      Surface::end();
      drawable = nil;
      marker = nil;
      auto owner = std::static_pointer_cast<MetalHost>(host);
      if (owner->active == handleId)
        owner->active = 0;
    }
  }
  ~Frame() override { end(); }
};
// The app: SDL, Metal and the shared Skia context. `gpuTime` is the GPU-time
// instrument (bit 0 of ys_host_create's and ys_app_create's flags).
std::shared_ptr<MetalApp> makeApp(int failStage, bool gpuTime, bool systemRequests) {
  require(liveApp.expired(), "one SDL app per process");
  auto app = std::make_shared<MetalApp>();
  app->failStage = failStage;
  require(SDL_SetHintWithPriority(SDL_HINT_KEYCODE_OPTIONS, "none",
                                  SDL_HINT_OVERRIDE),
          SDL_GetError());
  require(SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD), SDL_GetError());
  app->initialized = true;
  app->systemRequests = systemRequests;
  // How long a quit request may wait for the app's answer (tests shorten it).
  if (const char *timeout = getenv("YORE_NATIVE_QUIT_TIMEOUT_MS"))
    if (const double ms = atof(timeout); ms > 0) app->terminationTimeout = ms / 1000;
  if (systemRequests) [YoreQuitEvents install];
  require(failStage != 1, "injected SDL initialization failure");
  app->device = MTLCreateSystemDefaultDevice();
  app->queue = [app->device newCommandQueue];
  require(app->device && app->queue, "Metal unavailable");
  GrMtlBackendContext backend;
  backend.fDevice.reset(SkCFSafeRetain((__bridge GrMTLHandle)app->device));
  app->gpuTime = gpuTime;
  if (app->gpuTime)
    app->skiaQueue = [[YoreTimedCommandQueue alloc] initWithQueue:app->queue
                                                              log:app->spans];
  backend.fQueue.reset(SkCFSafeRetain(
      (__bridge GrMTLHandle)(app->gpuTime ? app->skiaQueue : app->queue)));
  app->context = GrDirectContexts::MakeMetal(backend);
  require(bool(app->context), "Skia Metal unavailable");
  app->context->setResourceCacheLimit(256 * 1024 * 1024);
  require(failStage != 3, "injected Metal initialization failure");
  app->testHooks = failStage == 5;
  app->eventClockOffset = CACurrentMediaTime() * 1000 - SDL_GetTicksNS() / 1e6;
  liveApp = app;
  return app;
}
// ys_window_create flags.
constexpr int kWindowBorderless = 1 << 0, kWindowResizable = 1 << 1, kWindowUtility = 1 << 2,
              kWindowPopupMenu = 1 << 3, kWindowTooltip = 1 << 4, kWindowHidden = 1 << 5;
// One window of `app`, registered under its handle. `outputMode` is the
// persistent output texture (MetalHost::outputMode). A popup menu or tooltip
// is a child of `parent` at (offsetX, offsetY) in its coordinates.
uint32_t makeWindow(const std::shared_ptr<MetalApp> &app, int w, int h, int flags,
                    MetalHost *parent, int offsetX, int offsetY, bool outputMode) {
  require(w > 0 && h > 0, "invalid window dimensions");
  require((flags & ~0x3f) == 0, "unknown window flags");
  const bool popup = flags & (kWindowPopupMenu | kWindowTooltip);
  require(!(flags & kWindowPopupMenu) || !(flags & kWindowTooltip), "a window is a menu or a tooltip");
  require(!popup || parent, "a popup window needs a parent");
  auto host = std::make_shared<MetalHost>();
  host->app = app;
  host->device = app->device;
  host->queue = app->queue;
  host->gpuTime = app->gpuTime;
  host->context = app->context;
  host->testHooks = app->testHooks;
  host->outputMode = outputMode;
  host->pending.reserve(2);
  SDL_WindowFlags sdl = SDL_WINDOW_METAL | SDL_WINDOW_HIGH_PIXEL_DENSITY;
  if (flags & kWindowBorderless) sdl |= SDL_WINDOW_BORDERLESS;
  if (flags & kWindowResizable) sdl |= SDL_WINDOW_RESIZABLE;
  if (flags & kWindowUtility) sdl |= SDL_WINDOW_UTILITY;
  if (flags & kWindowPopupMenu) sdl |= SDL_WINDOW_POPUP_MENU;
  if (flags & kWindowTooltip) sdl |= SDL_WINDOW_TOOLTIP;
  if (flags & kWindowHidden) sdl |= SDL_WINDOW_HIDDEN;
  host->window = popup ? SDL_CreatePopupWindow(parent->window, offsetX, offsetY, w, h, sdl)
                       : SDL_CreateWindow("Yore", w, h, sdl);
  require(host->window, SDL_GetError());
  if (parent && !popup) require(SDL_SetWindowParent(host->window, parent->window), SDL_GetError());
  host->setParentHost(parent);
  require(app->failStage != 2, "injected window initialization failure");
  host->view = SDL_Metal_CreateView(host->window);
  require(host->view, SDL_GetError());
  NSWindow *nativeWindow = (__bridge NSWindow *)SDL_GetPointerProperty(
      SDL_GetWindowProperties(host->window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
  require(nativeWindow, "native window unavailable");
  host->fileDrag = [[YoreFileDragPeer alloc] initWithView:nativeWindow.contentView];
  host->print = [[YorePrintPeer alloc] initWithWindow:nativeWindow];
  MetalHost *owner = host.get();
  // Above SDL's Metal view; SDL's window still takes every path drop.
  host->filePromises = [[YoreFilePromiseDestination alloc] initWithContent:nativeWindow.contentView emit:^(int kind, double x, double y, uint64_t token, NSString *text) {
    Event event;
    event.values[0] = kind;
    event.values[2] = x;
    event.values[3] = y;
    event.values[4] = token;
    event.values[15] = owner->handle;
    if (text) {
      NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
      event.text.assign(static_cast<const char *>(data.bytes), data.length);
    }
    event.values[12] = event.text.size();
    owner->app->events.push_back(std::move(event));
  }];
  host->textAccessibility = [[YoreTextAccessibilityPeer alloc] initWithView:nativeWindow.contentView action:^(uint64_t token, uint64_t revision, int kind, NSUInteger start, NSUInteger length, NSString *text) {
    Event event;
    event.values[0] = 16 + kind;
    event.values[1] = token;
    event.values[2] = revision;
    event.values[3] = start;
    event.values[4] = start + length;
    event.values[15] = owner->handle;
    if (text) {
      NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
      event.text.assign(static_cast<const char *>(data.bytes), data.length);
    }
    owner->app->events.push_back(std::move(event));
  }];
  host->accessibilityTree = [[YoreAccessibilityTree alloc] initWithView:nativeWindow.contentView text:host->textAccessibility action:^(int kind, uint64_t root, uint64_t widget) {
    // 20: press, 21: focus — the shared renderer decides what they do.
    Event event;
    event.values[0] = 20 + kind;
    event.values[1] = root;
    event.values[2] = widget;
    event.values[15] = owner->handle;
    owner->app->events.push_back(std::move(event));
  }];
  host->layer = (__bridge CAMetalLayer *)SDL_Metal_GetLayer(host->view);
  host->layer.device = host->device;
  host->layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
  host->layer.framebufferOnly = NO;
  // Every present waits for the display's refresh: a drawable is never
  // swapped mid-scan, so a frame cannot tear. CAMetalLayer's default, stated
  // here and checked at every present (ys_frame_present) so nothing turns it
  // off unnoticed.
  host->layer.displaySyncEnabled = YES;
  host->failInitialPoll = app->failStage == 4;
  host->geometry();
  host->sdlId = SDL_GetWindowID(host->window);
  require(host->sdlId, SDL_GetError());
  app->windows[host->sdlId] = owner;
  host->handle = put(host);
  // Text input is enabled only when an editing session owns it. Shortcut
  // events are not committed text; this host has no editing session yet.
  return host->handle;
}
NSWindow *nativeWindowOf(const MetalHost &host) {
  NSWindow *window = (__bridge NSWindow *)SDL_GetPointerProperty(
      SDL_GetWindowProperties(host.window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
  require(window, "native window unavailable");
  return window;
}
// Closes a window handle: refused while it has a frame, an export, a print
// or GPU resources out.
int closeWindow(uint32_t h) {
  auto host = get<MetalHost>(h);
  require(!host->active, "host has active frame");
  require(![host->fileDrag pending], "host has pending file export");
  require(![host->print pending], "host has a print in progress");
  require(host.use_count() == 2, "host has live GPU resources");
  host->close();
  handles.erase(h);
  return 1;
}
} // namespace
@implementation YoreQuitEvents
+ (void)install {
  static YoreQuitEvents *installed = nil;
  if (installed) return;
  installed = [YoreQuitEvents new];
  [NSAppleEventManager.sharedAppleEventManager setEventHandler:installed
                                                   andSelector:@selector(quit:reply:)
                                                 forEventClass:kCoreEventClass
                                                    andEventID:kAEQuitApplication];
}
- (void)quit:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
  auto app = liveApp.lock();
  // No app (it is going away), or a one-window app that answers no quit
  // requests: nothing is left to ask, the quit stands (SDL's quit).
  if (!app || !app->systemRequests) {
    [NSApp terminate:nil];
    return;
  }
  const auto suspension = [NSAppleEventManager.sharedAppleEventManager suspendCurrentAppleEvent];
  // No C++ exception may unwind through AppKit's frames (a full event
  // queue throws): the quit is then cancelled, and the app keeps running.
  try {
    Event out;
    out.values[0] = 37;
    out.values[1] = CACurrentMediaTime() * 1000;
    app->push(std::move(out));
    app->terminations.emplace_back(suspension, CACurrentMediaTime());
  } catch (const std::exception &error) {
    fprintf(stderr, "[yore-skia] warning: a quit request could not be queued (%s); cancelled\n",
            error.what());
    MetalApp::answerTermination(suspension, false);
  } catch (...) {
    MetalApp::answerTermination(suspension, false);
  }
}
@end
// A one-window app: the full desktop's window (resizable, with a title bar).
YORE_EXPORT uint32_t ys_host_create(int w, int h, int failStage, int flags) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    @autoreleasepool {
      require(w > 0 && h > 0, "invalid window dimensions");
      auto app = makeApp(failStage, (flags & 1) != 0, false);
      return makeWindow(app, w, h, kWindowResizable, nullptr, 0, 0,
                        (flags & 2) ? true : (flags & 4) ? false : kOutputTextureDefault);
    }
  });
}
YORE_EXPORT uint32_t ys_app_create(int failStage, int flags) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    @autoreleasepool {
      return put(makeApp(failStage, (flags & 1) != 0, true));
    }
  });
}
YORE_EXPORT int ys_app_close(uint32_t app) noexcept {
  return mainBoundary<int>(-1, [&] {
    get<MetalApp>(app);
    handles.erase(app);
    return 1;
  });
}
// Answers the quit requests (event 37) waiting now: allow != 0 lets the quit
// (a logout) go on, 0 cancels it. Returns how many were waiting.
YORE_EXPORT int ys_app_reply_terminate(uint32_t app, int allow) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      return get<MetalApp>(app)->replyTerminate(allow != 0);
    }
  });
}
// The app's menu bar (../macos/menu-bar.mm) from `json`, the description
// sdk/platform/native/macos/menu-bar.ts sends. Choosing an item queues
// app-wide event 38 with its command id as the text; a key-down the menu bar
// takes is not also queued as the window's key. A many-window app's only.
YORE_EXPORT int ys_app_set_menu(uint32_t app, const uint8_t *json, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto owner = get<MetalApp>(app);
      require(owner->systemRequests, "only a many-window app has a menu bar");
      require(json && bytes > 0, "missing menu bar description");
      YoreMenuBar *bar = YoreMenuBar.shared;
      // No C++ exception may unwind through AppKit's frames (a full event
      // queue throws): the choice is then dropped, with a warning.
      bar.onCommand = ^(NSString *command) {
        try {
          if (auto live = liveApp.lock()) {
            Event out;
            out.values[0] = 38;
            out.values[1] = CACurrentMediaTime() * 1000;
            out.text = command.UTF8String ?: "";
            live->push(std::move(out));
          }
        } catch (const std::exception &error) {
          fprintf(stderr, "[yore-skia] warning: a menu choice could not be queued (%s)\n",
                  error.what());
        } catch (...) {
          fprintf(stderr, "[yore-skia] warning: a menu choice could not be queued\n");
        }
      };
      bar.onKeyTaken = ^(unsigned short keyCode, NSEventModifierFlags flags) {
        if (auto live = liveApp.lock()) {
          // Bounded: each pump forgets what it did not find.
          if (live->menuTaken.size() < 64)
            live->menuTaken.push_back({keyCode, MetalApp::takenModifiers(flags)});
        }
      };
      NSString *failure = nil;
      require([bar apply:[NSData dataWithBytes:json length:bytes] failure:&failure],
              failure.UTF8String ?: "menu bar description unreadable");
      return 1;
    }
  });
}
// Test hooks on an app made with failure stage 5 (refused on any other).
// op 1: NSApp's main menu as NUL-terminated JSON in `out` (3 when `out` is
// too short: its first four bytes hold the size needed, little-endian);
// `in` unused. op 2: chooses the item at `in`, a JSON array of indices from
// the main menu down, as a click would (1 when chosen, 0 when there is none
// or it is disabled). op 3: a key press as the system delivers it: SDL's
// key-down for a window, then the NSEvent through NSApp (the menu bar's key
// equivalents); `in` is {"window", "scancode", "keyCode", "characters",
// "modifiers": ["cmd","shift","alt","ctrl"], "sdlOnly"} (`sdlOnly` true:
// SDL's key-down alone, with no NSEvent).
YORE_EXPORT int ys_app_menu_test(uint32_t app, int op, const uint8_t *in, size_t inBytes,
                                 uint8_t *out, size_t outBytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto owner = get<MetalApp>(app);
      require(owner->testHooks, "app test hooks are off");
      id input = nil;
      if (op != 1) {
        require(in && inBytes > 0, "missing menu test input");
        input = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:in length:inBytes]
                                                options:0
                                                  error:nil];
      }
      switch (op) {
      case 1: {
        NSData *json = [[YoreMenuBar.shared snapshot] dataUsingEncoding:NSUTF8StringEncoding];
        if (outBytes < json.length + 1) {
          require(out && outBytes >= 4, "short menu snapshot buffer");
          const uint32_t needed = uint32_t(json.length + 1);
          memcpy(out, &needed, 4);
          return 3;
        }
        memcpy(out, json.bytes, json.length);
        out[json.length] = 0;
        return 1;
      }
      case 2:
        require([input isKindOfClass:NSArray.class], "menu path is not an array");
        return [YoreMenuBar.shared performItemAtPath:input] ? 1 : 0;
      case 3: {
        require([input isKindOfClass:NSDictionary.class], "key press is not an object");
        NSDictionary *press = input;
        auto host = get<MetalHost>(uint32_t([press[@"window"] unsignedIntValue]));
        require(host->app == owner, "window of another app");
        NSEventModifierFlags flags = 0;
        SDL_Keymod mod = SDL_KMOD_NONE;
        for (NSString *name in press[@"modifiers"]) {
          if ([name isEqual:@"cmd"]) flags |= NSEventModifierFlagCommand, mod |= SDL_KMOD_LGUI;
          if ([name isEqual:@"shift"]) flags |= NSEventModifierFlagShift, mod |= SDL_KMOD_LSHIFT;
          if ([name isEqual:@"alt"]) flags |= NSEventModifierFlagOption, mod |= SDL_KMOD_LALT;
          if ([name isEqual:@"ctrl"]) flags |= NSEventModifierFlagControl, mod |= SDL_KMOD_LCTRL;
        }
        const auto scancode = SDL_Scancode([press[@"scancode"] intValue]);
        const unsigned short keyCode = [press[@"keyCode"] unsignedShortValue];
        NSString *characters = press[@"characters"];
        require([characters isKindOfClass:NSString.class], "key press has no characters");
        SDL_Event key{};
        key.type = SDL_EVENT_KEY_DOWN;
        key.key.timestamp = SDL_GetTicksNS();
        key.key.windowID = SDL_GetWindowID(host->window);
        key.key.scancode = scancode;
        key.key.key = SDL_GetKeyFromScancode(scancode, SDL_KMOD_NONE, false);
        key.key.mod = mod;
        key.key.raw = keyCode;
        key.key.down = true;
        require(SDL_PushEvent(&key), SDL_GetError());
        // SDL's key-down only, as a key the system did not show the menu bar.
        if ([press[@"sdlOnly"] isKindOfClass:NSNumber.class] && [press[@"sdlOnly"] boolValue])
          return 1;
        NSWindow *window = (__bridge NSWindow *)SDL_GetPointerProperty(
            SDL_GetWindowProperties(host->window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
        NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown
                                          location:NSZeroPoint
                                     modifierFlags:flags
                                         timestamp:NSProcessInfo.processInfo.systemUptime
                                      windowNumber:window.windowNumber
                                           context:nil
                                        characters:characters
                       charactersIgnoringModifiers:characters
                                         isARepeat:NO
                                           keyCode:keyCode];
        [NSApp sendEvent:event];
        return 1;
      }
      default:
        require(false, "unknown app menu test hook");
        return 0;
      }
    }
  });
}
YORE_EXPORT uint32_t ys_window_create(uint32_t app, int w, int h, int flags, uint32_t parent,
                                      int offsetX, int offsetY) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    @autoreleasepool {
      auto owner = get<MetalApp>(app);
      std::shared_ptr<MetalHost> parentHost = parent ? get<MetalHost>(parent) : nullptr;
      require(!parentHost || parentHost->app == owner, "parent window of another app");
      return makeWindow(owner, w, h, flags, parentHost.get(), offsetX, offsetY,
                        kOutputTextureDefault);
    }
  });
}
YORE_EXPORT int ys_window_destroy(uint32_t window) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      return closeWindow(window);
    }
  });
}
// dark, reducedMotion, active (the app is frontmost). Also drains SDL's
// queue into the app's, as every window poll does.
YORE_EXPORT int ys_app_poll(uint32_t app, double *out, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      require(out && bytes >= 3 * sizeof(double), "short app status");
      auto owner = get<MetalApp>(app);
      owner->pump();
      out[0] = [[NSApp.effectiveAppearance bestMatchFromAppearancesWithNames:@[
        NSAppearanceNameAqua, NSAppearanceNameDarkAqua
      ]] isEqualToString:NSAppearanceNameDarkAqua];
      out[1] = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
      out[2] = NSApp.isActive;
      return 1;
    }
  });
}
// Drains SDL's queue into the app's (as ys_app_poll does) and answers how
// many events wait there: a run loop with nothing else to do asks this
// between its turns, and runs one only when it is not 0.
YORE_EXPORT int ys_app_pending(uint32_t app) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto owner = get<MetalApp>(app);
      owner->pump();
      return static_cast<int>(std::min<size_t>(owner->events.size(), INT_MAX));
    }
  });
}
// The app's pointer cursor, shown over whichever of its windows the pointer
// is in (SDL's cursor is the process's). With no pixels: SDL_SystemCursor
// `system`, or -1 to hide the cursor. With pixels: a colour cursor of
// width x height straight RGBA with its hotspot. 1 once SDL shows it.
YORE_EXPORT int ys_app_cursor(uint32_t app, int system, const uint8_t *rgba, size_t bytes,
                              int width, int height, int hotX, int hotY) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto owner = get<MetalApp>(app);
      if (!bytes) {
        if (system < 0) {
          require(SDL_HideCursor(), SDL_GetError());
          return 1;
        }
        require(system < SDL_SYSTEM_CURSOR_COUNT, "unknown system cursor");
        auto found = owner->systemCursors.find(system);
        SDL_Cursor *cursor = found == owner->systemCursors.end() ? nullptr : found->second;
        if (!cursor) {
          cursor = SDL_CreateSystemCursor(static_cast<SDL_SystemCursor>(system));
          require(cursor, SDL_GetError());
          owner->systemCursors[system] = cursor;
        }
        require(SDL_ShowCursor(), SDL_GetError());
        require(SDL_SetCursor(cursor), SDL_GetError());
        return SDL_GetCursor() == cursor ? 1 : 0;
      }
      require(rgba, "missing cursor pixels");
      require(width > 0 && height > 0 && width <= 256 && height <= 256, "invalid cursor size");
      require(bytes == static_cast<size_t>(width) * height * 4, "cursor pixels do not match its size");
      require(hotX >= 0 && hotX < width && hotY >= 0 && hotY < height, "cursor hotspot outside it");
      std::vector<uint8_t> pixels(rgba, rgba + bytes);
      SDL_Surface *surface = SDL_CreateSurfaceFrom(width, height, SDL_PIXELFORMAT_ABGR8888,
                                                   pixels.data(), width * 4);
      require(surface, SDL_GetError());
      SDL_Cursor *cursor = SDL_CreateColorCursor(surface, hotX, hotY);
      if (!cursor) {
        SDL_DestroySurface(surface);
        require(false, SDL_GetError());
      }
      require(SDL_ShowCursor(), SDL_GetError());
      if (!SDL_SetCursor(cursor)) {
        SDL_DestroyCursor(cursor);
        SDL_DestroySurface(surface);
        require(false, SDL_GetError());
      }
      // The one shown before is no longer SDL's: let it go.
      if (owner->imageCursor) SDL_DestroyCursor(owner->imageCursor);
      if (owner->imageSurface) SDL_DestroySurface(owner->imageSurface);
      owner->imageCursor = cursor;
      owner->imageSurface = surface;
      owner->imagePixels = std::move(pixels);
      return SDL_GetCursor() == cursor ? 1 : 0;
    }
  });
}
// width,height,revision,submitted,completed,inflight,logicalWidth,logicalHeight,
// latestPresentedTimeMs,latestPresentedFrame,SDL monotonic time ms,
// dark,reducedMotion,hidden,focused,gpuLatencyMs, then the last measured
// frame's gpuFrameMs,gpuBusyMs,gpuIdleGapMs,gpuTailMs,gpuBuffers,gpuFrame and
// the count of frames measured (see MetalApp::measureGpu), then whether the
// output texture is on and the presents it skipped (no drawable).
YORE_EXPORT int ys_host_poll(uint32_t h, double *out, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      require(out && bytes >= 25 * sizeof(double), "short host status");
      auto host = get<MetalHost>(h);
      host->poll();
      out[0] = host->width;
      out[1] = host->height;
      out[2] = host->revision;
      out[3] = host->submitted;
      out[4] = host->completed;
      out[5] = host->pending.size();
      out[6] = host->logicalWidth;
      out[7] = host->logicalHeight;
      out[8] = host->lastPresented;
      out[9] = host->lastPresentedFrame;
      out[10] = CACurrentMediaTime() * 1000;
      out[11] = [[NSApp.effectiveAppearance bestMatchFromAppearancesWithNames:@[
        NSAppearanceNameAqua, NSAppearanceNameDarkAqua
      ]] isEqualToString:NSAppearanceNameDarkAqua];
      out[12] =
          NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
      const auto flags = SDL_GetWindowFlags(host->window);
      out[13] = (flags & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) != 0;
      out[14] = (flags & SDL_WINDOW_INPUT_FOCUS) != 0;
      out[15] = host->gpuLatencyMs;
      out[16] = host->app->gpuLast.frameMs;
      out[17] = host->app->gpuLast.busyMs;
      out[18] = host->app->gpuLast.idleGapMs;
      out[19] = host->app->gpuLast.tailMs;
      out[20] = host->app->gpuLast.buffers;
      out[21] = host->app->gpuLast.frame;
      out[22] = host->app->gpuTimed;
      out[23] = host->outputMode;
      out[24] = host->skippedPresents;
      // A caller that asks for 26 values also gets the layer's display sync.
      if (bytes >= 26 * sizeof(double)) out[25] = host->layer.displaySyncEnabled ? 1 : 0;
      return 1;
    }
  });
}
// Drains the per-frame GPU timings measured since the last call, oldest first,
// seven doubles each: frame,frameMs,busyMs,idleGapMs,tailMs,buffers,lateSpans.
// Returns how many were written; the rest stay for the next call. At most 256
// are kept. None are measured unless the host was made with the GPU-time flag.
YORE_EXPORT int ys_host_gpu_frames(uint32_t h, double *out, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(h);
    host->app->measureGpu();
    const size_t room = out ? bytes / (7 * sizeof(double)) : 0;
    int n = 0;
    while (n < int(room) && !host->app->gpuTimings.empty()) {
      const auto &t = host->app->gpuTimings.front();
      double *row = out + n * 7;
      row[0] = t.frame;
      row[1] = t.frameMs;
      row[2] = t.busyMs;
      row[3] = t.idleGapMs;
      row[4] = t.tailMs;
      row[5] = t.buffers;
      row[6] = t.lateSpans;
      host->app->gpuTimings.pop_front();
      ++n;
    }
    return n;
  });
}
// GpuAttribution over a scripted arrival order, for tests: `events` holds
// `count` rows of eight doubles, in seconds. Kind 0 = a Skia span arrives
// (0,created,start,end,0,0,0,0); kind 1 = a frame is measured
// (1,frame,markerStart,markerEnd,presentStart,presentEnd,flushed,committed).
// Writes one seven-double timing row per measured frame (as
// ys_host_gpu_frames does) and returns how many.
YORE_EXPORT int ys_gpu_time_replay(const double *events, size_t eventBytes, uint32_t count,
                                   double *out, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    require((events || !count) && eventBytes >= size_t(count) * 8 * sizeof(double),
            "short replay events");
    GpuAttribution attribution;
    const size_t room = out ? bytes / (7 * sizeof(double)) : 0;
    int n = 0;
    for (size_t i = 0; i < count; i++) {
      const double *e = events + i * 8;
      if (e[0] == 0) {
        attribution.add({e[1], e[2], e[3]});
        continue;
      }
      GpuFrameTiming t;
      if (!attribution.measure(uint32_t(e[1]), e[2], e[3], e[4], e[5], e[6], e[7], t)) continue;
      require(size_t(n) < room, "short replay result");
      double *row = out + n * 7;
      row[0] = t.frame;
      row[1] = t.frameMs;
      row[2] = t.busyMs;
      row[3] = t.idleGapMs;
      row[4] = t.tailMs;
      row[5] = t.buffers;
      row[6] = t.lateSpans;
      ++n;
    }
    return n;
  });
}
namespace {
// Moves the oldest event of `app` out: its 16 values (values[15] its window's
// handle, 0 for app-wide) and its text. 2 when `text` is too short (the event
// stays; values[12] is the length needed), 0 when none is queued.
int takeEvent(MetalApp &app, double *out, size_t n, uint8_t *text, size_t length) {
  if (app.events.empty())
    return 0;
  require(out && n >= 16 * sizeof(double), "short event result");
  auto &event = app.events.front();
  memcpy(out, event.values.data(), 16 * sizeof(double));
  out[12] = event.text.size();
  if (length < event.text.size())
    return 2;
  if (!event.text.empty()) {
    require(text, "missing event text buffer");
    memcpy(text, event.text.data(), event.text.size());
  }
  app.events.pop_front();
  return 1;
}
} // namespace
// The app's events, through any of its windows (a one-window app's only).
YORE_EXPORT int ys_host_event(uint32_t h, double *out, size_t n, uint8_t *text,
                              size_t length) noexcept {
  return mainBoundary<int>(-1, [&] {
    return takeEvent(*get<MetalHost>(h)->app, out, n, text, length);
  });
}
// Drains SDL's queue first when the app's is empty, so an app need not poll
// a window to see its events.
YORE_EXPORT int ys_app_event(uint32_t app, double *out, size_t n, uint8_t *text,
                             size_t length) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto owner = get<MetalApp>(app);
      if (owner->events.empty()) owner->pump();
      return takeEvent(*owner, out, n, text, length);
    }
  });
}
YORE_EXPORT int ys_host_resize(uint32_t h, int w, int height) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      host->holdResizeTo(w, height);
      require(SDL_SetWindowSize(host->window, w, height), SDL_GetError());
      host->geometry();
      return 1;
    }
  });
}
YORE_EXPORT int ys_host_capture(uint32_t h, int capture) noexcept {
  return mainBoundary<int>(-1, [&] {
    get<MetalHost>(h);
    require(SDL_CaptureMouse(capture), SDL_GetError());
    return 1;
  });
}
YORE_EXPORT int ys_host_relative_mouse(uint32_t h, int enabled) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(h);
    require(SDL_SetWindowRelativeMouseMode(host->window, enabled != 0), SDL_GetError());
    return 1;
  });
}
YORE_EXPORT int ys_host_close(uint32_t h) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      return closeWindow(h);
    }
  });
}
// Test hooks on a host made with failure stage 5 (refused on any other).
// op 1: the next output-texture present finds no drawable; 2: the next acquire
// fails after making its output handle; 3: abandons the Skia context, as a
// lost GPU device does; 4: writes the RGBA of (x, y) in the last drawable a
// present wrote to `out` (4 bytes), waiting for its present buffer; 5: the
// hit test at (x, y); 6: the resize hold's state (2 bytes); 7: runs the main
// run loop in event-tracking mode for x ms.
YORE_EXPORT int ys_host_test(uint32_t h, int op, int x, int y, uint8_t *out,
                             size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      require(host->testHooks, "host test hooks are off");
      switch (op) {
      case 1:
        ++host->testDropDrawables;
        return 1;
      case 2:
        host->testFailAcquire = true;
        return 1;
      case 3:
        host->context->abandonContext();
        return 1;
      case 4: {
        require(out && bytes >= 4, "short test pixel");
        require(host->testReadbackCommand, "no drawable presented");
        [host->testReadbackCommand waitUntilCompleted];
        require(host->testReadbackCommand.status == MTLCommandBufferStatusCompleted,
                "GPU command failed");
        require(x >= 0 && y >= 0 && NSUInteger(x) < host->testReadbackWidth &&
                    NSUInteger(y) < host->testReadbackHeight,
                "test pixel out of bounds");
        const uint8_t *bgra = static_cast<const uint8_t *>(host->testReadback.contents) +
                              (NSUInteger(y) * host->testReadbackWidth + NSUInteger(x)) * 4;
        out[0] = bgra[2];
        out[1] = bgra[1];
        out[2] = bgra[0];
        out[3] = bgra[3];
        return 1;
      }
      case 5:
        // The hit test's answer at (x, y) in window points, as SDL gets it.
        require(out && bytes >= 1, "short test hit");
        out[0] = uint8_t(host->hitTest(float(x), float(y)));
        return 1;
      case 6:
        // The resize hold (MetalApp::holdResize): whether this window waits
        // in it for its new-size frame, and whether any hold is open.
        require(out && bytes >= 2, "short test hold");
        out[0] = host->app && host->app->resizeWaitsFor(host.get()) ? 1 : 0;
        out[1] = host->app && host->app->resizeHeld ? 1 : 0;
        return 1;
      case 7:
        // Spins the main run loop in AppKit's event-tracking mode for x ms,
        // as a nested tracking loop (a live resize, an open menu) does,
        // with no SDL pump and no JavaScript in between.
        require(x >= 0 && x <= 5000, "test run-loop time out of range");
        // Run again until the time is up, as a tracking loop asks for its
        // next event: a run returns early when stopped (a stop left pending
        // from before) or when a source fires.
        for (const double until = CACurrentMediaTime() + x / 1000.0;;) {
          const double left = until - CACurrentMediaTime();
          if (left <= 0) break;
          CFRunLoopRunInMode((__bridge CFStringRef)NSEventTrackingRunLoopMode, left, false);
        }
        return 1;
      default:
        require(false, "unknown host test hook");
        return 0;
      }
    }
  });
}
// `info` receives two int32s: the frame's buffer age (1 when the surface
// still holds the last frame presented on it, else 0) and the handle of the
// surface to draw on when the output texture is on (0: draw on the returned
// frame handle itself, the direct path). The output surface handle is the
// same every frame of one geometry revision.
YORE_EXPORT uint32_t ys_frame_acquire(uint32_t h, uint32_t revision, int32_t *info,
                                      size_t bytes) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    @autoreleasepool {
      require(info && bytes >= 2 * sizeof(int32_t), "short frame info");
      auto host = get<MetalHost>(h);
      host->poll();
      require(host->revision == revision, "stale geometry");
      require(!host->active, "active frame exists");
      require(host->pending.size() < 2, "presentation backpressure");
      // A lost device (its Skia context abandoned) has no frame to give: the
      // texture's pixels are no longer the last frame's, and nothing drawn
      // reaches it. Unavailable, never age 1 on a dead texture.
      if (host->context->abandoned()) {
        host->outputComplete = false;
        require(false, "GPU context lost");
      }
      // A new output handle made below and not yet returned: a failure before
      // this acquire returns releases it, or it would hold the host past
      // ys_host_close's live-resource check with JS never told of it.
      uint32_t unreported = 0;
      struct ReleaseUnreported {
        uint32_t &handle;
        MetalHost &host;
        ~ReleaseUnreported() {
          if (!handle) return;
          handles.erase(handle);
          if (host.output == handle) host.output = 0;
        }
      } releaseUnreported{unreported, *host};
      auto frame = std::make_shared<Frame>();
      frame->host = host;
      frame->frame = true;
      frame->revision = revision;
      int32_t age = 0;
      if (host->outputMode) {
        // The texture's handle is current while JS holds it and it belongs to
        // this revision. Otherwise make a new one: a new texture for a new
        // revision, or a new handle over the kept texture if JS released it.
        auto it = handles.find(host->output);
        auto current = it == handles.end() ? nullptr : std::dynamic_pointer_cast<Surface>(it->second);
        const bool live = current && !current->ended && host->outputSurface &&
                          current->surface == host->outputSurface &&
                          host->outputRevision == revision;
        if (!live) {
          if (current) current->end(); // the old revision's: frees its texture
          if (host->outputRevision != revision || !host->outputSurface) {
            host->outputSurface.reset();
            host->outputTexture = nil;
            MTLTextureDescriptor *descriptor = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                             width:NSUInteger(host->width)
                                            height:NSUInteger(host->height)
                                         mipmapped:NO];
            descriptor.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
            descriptor.storageMode = MTLStorageModePrivate;
            host->outputTexture = [host->device newTextureWithDescriptor:descriptor];
            require(host->outputTexture, "output texture unavailable");
            GrMtlTextureInfo texture;
            texture.fTexture.reset(SkCFSafeRetain((__bridge GrMTLHandle)host->outputTexture));
            auto backend = GrBackendTextures::MakeMtl(host->width, host->height,
                                                      skgpu::Mipmapped::kNo, texture);
            host->outputSurface = SkSurfaces::WrapBackendTexture(
                host->context.get(), backend, kTopLeft_GrSurfaceOrigin, 1,
                kBGRA_8888_SkColorType, SkColorSpace::MakeSRGB(), nullptr);
            require(bool(host->outputSurface), "output texture wrapping failed");
            host->outputRevision = revision;
          }
          auto surface = std::make_shared<Surface>();
          surface->host = host;
          surface->surface = host->outputSurface;
          host->output = put(surface);
          unreported = host->output;
          // A new handle is a new surface to its caller: nothing it drew is
          // on it yet.
          host->outputComplete = false;
        }
        age = host->outputComplete ? 1 : 0;
        frame->surface = host->outputSurface;
      } else {
        frame->drawable = [host->layer nextDrawable];
        require(frame->drawable, "drawable unavailable");
      }
      require(!std::exchange(host->testFailAcquire, false), "injected acquire failure");
      // The frame's GPU-time marker: committed before Skia records anything
      // for this frame, so it runs before all of the frame's GPU work. An
      // empty buffer may be given no GPU timestamps; one empty blit pass
      // makes it a real submission.
      if (host->gpuTime) {
        frame->marker = [host->queue commandBuffer];
        require(frame->marker, "GPU marker unavailable");
        [[frame->marker blitCommandEncoder] endEncoding];
        [frame->marker commit];
      }
      if (!host->outputMode) {
        require(frame->drawable.texture.width == NSUInteger(host->width) &&
                    frame->drawable.texture.height == NSUInteger(host->height),
                "drawable geometry mismatch");
        GrMtlTextureInfo texture;
        texture.fTexture.reset(
            SkCFSafeRetain((__bridge GrMTLHandle)frame->drawable.texture));
        auto target =
            GrBackendRenderTargets::MakeMtl(host->width, host->height, texture);
        frame->surface = SkSurfaces::WrapBackendRenderTarget(
            host->context.get(), target, kTopLeft_GrSurfaceOrigin,
            kBGRA_8888_SkColorType, SkColorSpace::MakeSRGB(), nullptr);
        require(bool(frame->surface), "drawable wrapping failed");
      }
      frame->handleId = put(frame);
      unreported = 0;
      host->active = frame->handleId;
      info[0] = age;
      info[1] = host->outputMode ? int32_t(host->output) : 0;
      return frame->handleId;
    }
  });
}
YORE_EXPORT int ys_canvas_read(uint32_t h, int x, int y, int w, int ht,
                               uint8_t *pixels, size_t length,
                               int alpha) noexcept {
  return boundary<int>(-1, [&] {
    const auto target = get<Canvas>(h);
    if (target->owner && target->owner->host) mainThread();
    require(alpha == 2 || alpha == 3, "invalid alpha type");
    // GPU readback creates autoreleased Metal staging resources. A streaming
    // caller can enter this C ABI many times in one Bun event loop; without a
    // pool here those resources accumulate until the outer loop drains.
    @autoreleasepool {
      span(pixels, length, w, ht, size_t(w) * 4);
      return target->target()->readPixels(
                 rgba(w, ht).makeAlphaType(SkAlphaType(alpha)), pixels,
                 size_t(w) * 4, x, y)
                 ? 1
                 : 0;
    }
  });
}
// Presents the frame. `rects` holds `count` device-pixel rectangles (four
// int32s each: left, top, right, bottom), what changed since the frame last
// presented; `count` -1 means all of it, and 0 that nothing did: no present
// at all. The output texture's present copies the whole texture into the
// drawable whatever changed (a drawable's contents are unknown), so the rects
// only ever decide 0 against not 0. Returns 1 when presented (or nothing to
// present), 2 when there was no drawable to present into: the texture holds
// the frame, and the next present shows it.
YORE_EXPORT int ys_frame_present(uint32_t h, const int32_t *rects, size_t bytes,
                                 int32_t count) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      require(count >= -1, "invalid damage count");
      require(count <= 0 || (rects && bytes >= size_t(count) * 4 * sizeof(int32_t)),
              "short damage rectangles");
      auto frame = get<Frame>(h);
      require(!frame->ended && !frame->presented, "invalid frame receipt");
      auto host = std::static_pointer_cast<MetalHost>(frame->host);
      host->geometry();
      // A frame from before a held resize keeps the hold: letting it go
      // here would show the new bounds with no frame drawn for them, which
      // is what the hold prevents. The expiry still bounds it.
      require(host->active == h && host->revision == frame->revision,
              "stale frame identity");
      // From here a held window's hold ends with this present whatever
      // happens: it presents inside the transaction (below), or it presents
      // nothing (no damage, no drawable, a failure) and gives up waiting, so
      // the other held windows' bounds are not kept for it until expiry.
      struct ResizeGiveUp {
        MetalHost *host;
        ~ResizeGiveUp() {
          if (host->app && host->app->resizeWaitsFor(host)) host->app->releaseResize(host);
        }
      } giveUp{host.get()};
      require(host->layer.displaySyncEnabled, "display sync turned off: frames could tear");
      if (count == 0) {
        // Nothing changed: the screen already shows this frame.
        frame->presented = true;
        return 1;
      }
      // The device was lost after this frame was acquired: what it drew never
      // reached the texture, so there is nothing whole to show.
      if (host->context->abandoned()) {
        host->outputComplete = false;
        require(false, "GPU context lost");
      }
      const bool texture = host->outputMode && !frame->drawable;
      // From here until the copy is committed the texture may hold a frame
      // that was never shown: a failure leaves it at age 0.
      if (texture) host->outputComplete = false;
      host->flush(frame->surface.get());
      const double flushedMedia = CACurrentMediaTime();
      if (texture) {
        if (host->testDropDrawables)
          --host->testDropDrawables; // injected: as if the layer had none free
        else
          frame->drawable = [host->layer nextDrawable];
        // No drawable (the layer has none free, or the window is hidden), or
        // one from before a resize this frame did not see: skip, not fail. The
        // texture holds the complete frame (age 1); the next present copies it.
        if (!frame->drawable || frame->drawable.texture.width != host->outputTexture.width ||
            frame->drawable.texture.height != host->outputTexture.height) {
          frame->drawable = nil;
          host->outputComplete = true;
          ++host->skippedPresents;
          frame->presented = true;
          return 2;
        }
      }
      id<MTLCommandBuffer> command = [host->queue commandBuffer];
      require(command, "presentation command unavailable");
      if (texture) {
        // The whole texture, on the present buffer (so GPU time counts it),
        // after Skia's buffers on the same queue.
        id<MTLBlitCommandEncoder> blit = [command blitCommandEncoder];
        require(blit, "presentation blit unavailable");
        [blit copyFromTexture:host->outputTexture toTexture:frame->drawable.texture];
        [blit endEncoding];
      }
      // Set once the readback is encoded, published after the commit: a
      // `require` that fails between them leaves the last committed
      // readback, never a buffer a test would wait on forever.
      NSUInteger readbackWidth = 0, readbackHeight = 0;
      bool readback = false;
      if (host->testHooks) {
        // What the drawable will show, copied out after everything that
        // writes it on this queue (Skia's buffers, the copy above).
        id<MTLTexture> shown = frame->drawable.texture;
        const NSUInteger w = shown.width, ht = shown.height, row = w * 4;
        if (!host->testReadback || host->testReadback.length < row * ht)
          host->testReadback = [host->device newBufferWithLength:row * ht
                                                         options:MTLResourceStorageModeShared];
        require(host->testReadback, "test readback unavailable");
        id<MTLBlitCommandEncoder> read = [command blitCommandEncoder];
        require(read, "test readback unavailable");
        [read copyFromTexture:shown
                     sourceSlice:0
                     sourceLevel:0
                    sourceOrigin:MTLOriginMake(0, 0, 0)
                      sourceSize:MTLSizeMake(w, ht, 1)
                        toBuffer:host->testReadback
               destinationOffset:0
          destinationBytesPerRow:row
        destinationBytesPerImage:row * ht];
        [read endEncoding];
        readback = true;
        readbackWidth = w;
        readbackHeight = ht;
      }
      if (std::getenv("YORE_SKIA_PRESENTATION_TRACE") && host->submitted % 64 == 0) {
        size_t reported = 0, dropped = 0;
        for (const auto &entry : host->timings) {
          if (entry->reported.load()) {
            ++reported;
            if (entry->presented.load() == 0) ++dropped;
          }
        }
        std::fprintf(stderr, "[native-presentation] submitted=%u completed=%u pending=%zu timing=%zu reported=%zu dropped=%zu skipped=%u\n",
          host->submitted, host->completed, host->pending.size(), host->timings.size(), reported, dropped, host->skippedPresents);
      }
      require(host->timings.size() < 256, "presentation timing queue overflow");
      auto timing = std::make_shared<Timing>();
      timing->frame = h;
      const NSUInteger traceW = frame->drawable.texture.width;
      const NSUInteger traceH = frame->drawable.texture.height;
      if (kResizeTrace)
        std::fprintf(stderr, "[native-resize] present t=%.3f rev=%u drawable=%lux%lu\n",
                     traceNowMs(), frame->revision, (unsigned long)traceW, (unsigned long)traceH);
      [frame->drawable addPresentedHandler:^(id<MTLDrawable> presented) {
        timing->presented.store(presented.presentedTime * 1000);
        timing->reported.store(true);
        if (kResizeTrace)
          std::fprintf(stderr, "[native-resize] shown t=%.3f drawable=%lux%lu\n",
                       presented.presentedTime * 1000, (unsigned long)traceW,
                       (unsigned long)traceH);
      }];
      host->timings.push_back(timing);
      // A held resize (MetalApp::holdResize) presents inside its transaction:
      // scheduled first, then the drawable joins the bounds it was drawn for.
      const bool withTransaction = host->layer.presentsWithTransaction;
      if (!withTransaction) [command presentDrawable:frame->drawable];
      std::shared_ptr<std::atomic<bool>> done;
      if (frame->marker) {
        done = std::make_shared<std::atomic<bool>>(false);
        [command addCompletedHandler:^(id<MTLCommandBuffer>) {
          done->store(true);
        }];
      }
      const double committedMedia = CACurrentMediaTime();
      [command commit];
      if (withTransaction) {
        [command waitUntilScheduled];
        [frame->drawable present];
        host->app->releaseResize(host.get());
      }
      if (readback) {
        host->testReadbackCommand = command;
        host->testReadbackWidth = readbackWidth;
        host->testReadbackHeight = readbackHeight;
      }
      if (frame->marker) {
        // Dropping the oldest unmeasured frame leaves the attribution's
        // lastCommitted at an older present, so the dropped frame's spans are
        // counted in the next measured frame as its own (inside spans, not
        // late ones), never lost.
        if (host->app->gpuPending.size() >= 16) host->app->gpuPending.pop_front();
        host->app->gpuPending.push_back(
            {h, frame->marker, command, flushedMedia, committedMedia, done});
      }
      host->pending.push_back({h, SDL_GetTicksNS() / 1e6,
                               CACurrentMediaTime(), command, frame->drawable});
      ++host->submitted;
      frame->presented = true;
      if (texture) host->outputComplete = true;
      return 1;
    }
  });
}

YORE_EXPORT uint32_t ys_host_clipboard_read(uint32_t h) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    get<MetalHost>(h);
    if (!SDL_HasClipboardText())
      return uint32_t(0);
    std::unique_ptr<char, decltype(&SDL_free)> text(SDL_GetClipboardText(),
                                                    SDL_free);
    require(bool(text), SDL_GetError());
    auto result = std::make_shared<Bytes>();
    result->data = SkData::MakeWithCopy(text.get(), std::strlen(text.get()));
    require(bool(result->data), "clipboard copy failed");
    return put(result);
  });
}
YORE_EXPORT int ys_host_clipboard_write(uint32_t h, const uint8_t *text,
                                        size_t n) noexcept {
  return mainBoundary<int>(-1, [&] {
    get<MetalHost>(h);
    require(text && n > 0 && text[n - 1] == 0 && !std::memchr(text, 0, n - 1),
            "invalid clipboard text span");
    return SDL_SetClipboardText(reinterpret_cast<const char *>(text)) ? 1 : 0;
  });
}

YORE_EXPORT uint32_t ys_host_clipboard_read_html(uint32_t h) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    get<MetalHost>(h);
    if (!SDL_HasClipboardData("text/html"))
      return uint32_t(0);
    size_t size = 0;
    std::unique_ptr<void, decltype(&SDL_free)> data(
        SDL_GetClipboardData("text/html", &size), SDL_free);
    require(bool(data), SDL_GetError());
    auto result = std::make_shared<Bytes>();
    result->data = SkData::MakeWithCopy(data.get(), size);
    require(bool(result->data), "clipboard copy failed");
    return put(result);
  });
}

YORE_EXPORT uint32_t ys_host_clipboard_read_png(uint32_t h) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    get<MetalHost>(h);
    if (!SDL_HasClipboardData("image/png"))
      return uint32_t(0);
    size_t size = 0;
    std::unique_ptr<void, decltype(&SDL_free)> data(
        SDL_GetClipboardData("image/png", &size), SDL_free);
    require(bool(data), SDL_GetError());
    auto result = std::make_shared<Bytes>();
    result->data = SkData::MakeWithCopy(data.get(), size);
    require(bool(result->data), "clipboard copy failed");
    return put(result);
  });
}

namespace {
struct RichClipboard {
  std::string text;
  std::string html;
};
const char *const kRichClipboardTypes[] = {"text/plain;charset=utf-8",
                                           "text/plain", "text/html"};
const void *RichClipboardData(void *userdata, const char *mime,
                              size_t *size) {
  auto content = static_cast<RichClipboard *>(userdata);
  const std::string &value =
      mime && std::strcmp(mime, "text/html") == 0 ? content->html : content->text;
  *size = value.size();
  return value.data();
}
void RichClipboardCleanup(void *userdata) {
  delete static_cast<RichClipboard *>(userdata);
}
} // namespace

YORE_EXPORT int ys_host_clipboard_write_rich(uint32_t h, const uint8_t *text,
                                             size_t n, const uint8_t *html,
                                             size_t m) noexcept {
  return mainBoundary<int>(-1, [&] {
    get<MetalHost>(h);
    require(text && n > 0 && text[n - 1] == 0 && !std::memchr(text, 0, n - 1),
            "invalid clipboard text span");
    require(html && m > 0 && html[m - 1] == 0 && !std::memchr(html, 0, m - 1),
            "invalid clipboard HTML span");
    auto content = new RichClipboard{
        std::string(reinterpret_cast<const char *>(text), n - 1),
        std::string(reinterpret_cast<const char *>(html), m - 1)};
    // SDL owns the content from here and releases it through the cleanup.
    return SDL_SetClipboardData(RichClipboardData, RichClipboardCleanup,
                                content, const_cast<const char **>(kRichClipboardTypes),
                                3)
               ? 1
               : 0;
  });
}

namespace {
const void *PngClipboardData(void *userdata, const char *, size_t *size) {
  auto data = static_cast<std::string *>(userdata);
  *size = data->size();
  return data->data();
}
void PngClipboardCleanup(void *userdata) { delete static_cast<std::string *>(userdata); }
}
YORE_EXPORT int ys_host_clipboard_write_png(uint32_t h, const uint8_t *bytes, size_t n) noexcept {
  return mainBoundary<int>(-1, [&] {
    get<MetalHost>(h);
    require(bytes && n > 0, "empty clipboard PNG");
    auto data = new std::string(reinterpret_cast<const char *>(bytes), n);
    const char *types[] = {"image/png"};
    return SDL_SetClipboardData(PngClipboardData, PngClipboardCleanup, data, types, 1) ? 1 : 0;
  });
}

// out: window number, left, top (screen points, top-left origin), and the
// byte length of the OS window's title, which goes to `title` when it fits.
YORE_EXPORT int ys_host_window_info(uint32_t h, double *out, size_t n, uint8_t *title,
                                    size_t titleBytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      require(out && n >= 4 * sizeof(double), "short window info");
      NSWindow *window = nativeWindowOf(*host);
      NSRect rect =
          [window convertRectToScreen:[window.contentView
                                          convertRect:window.contentView.bounds
                                               toView:nil]];
      out[0] = window.windowNumber;
      out[1] = rect.origin.x;
      out[2] = CGDisplayBounds(CGMainDisplayID()).size.height - NSMaxY(rect);
      NSData *name = [window.title ?: @"" dataUsingEncoding:NSUTF8StringEncoding];
      out[3] = name.length;
      if (name.length && titleBytes >= name.length) {
        require(title, "missing window title buffer");
        memcpy(title, name.bytes, name.length);
      }
      return 1;
    }
  });
}
namespace {
SDL_Window *windowOf(uint32_t h) { return get<MetalHost>(h)->window; }
} // namespace
// rects: count x [x, y, width, height] in window points; kinds: count int32
// SDL_HitTestResult values (0 normal, 1 drag, 2-9 resize top-left clockwise
// to left). None clears the hit test.
YORE_EXPORT int ys_window_set_hit_regions(uint32_t w, const float *rects, size_t rectBytes,
                                          const int32_t *kinds, size_t kindBytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(w);
    const size_t count = kindBytes / sizeof(int32_t);
    require(kindBytes % sizeof(int32_t) == 0 && rectBytes == count * 4 * sizeof(float),
            "hit regions and kinds disagree");
    require(!count || (rects && kinds), "missing hit regions");
    std::vector<MetalHost::HitRegion> regions;
    regions.reserve(count);
    for (size_t i = 0; i < count; i++) {
      const float *r = rects + i * 4;
      for (int j = 0; j < 4; j++) require(std::isfinite(r[j]), "invalid hit region");
      require(r[2] >= 0 && r[3] >= 0, "invalid hit region size");
      require(kinds[i] >= SDL_HITTEST_NORMAL && kinds[i] <= SDL_HITTEST_RESIZE_LEFT,
              "invalid hit region kind");
      regions.push_back({{r[0], r[1], r[2], r[3]}, SDL_HitTestResult(kinds[i])});
    }
    host->hitRegions = std::move(regions);
    if (host->hitRegions.empty()) {
      require(SDL_SetWindowHitTest(host->window, nullptr, nullptr), SDL_GetError());
      return 1;
    }
    require(SDL_SetWindowHitTest(
                host->window,
                [](SDL_Window *, const SDL_Point *point, void *data) {
                  return static_cast<MetalHost *>(data)->hitTest(float(point->x), float(point->y));
                },
                host.get()),
            SDL_GetError());
    return 1;
  });
}
// op: 0 minimize, 1 maximize, 2 restore, 3 raise (to the front without
// activating), 4 show, 5 hide, 6 focus (the key window of the active app).
// Asynchronous on macOS: the window's status and events follow.
YORE_EXPORT int ys_window_op(uint32_t w, int op) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(w);
      SDL_Window *window = host->window;
      switch (op) {
      case 0: require(SDL_MinimizeWindow(window), SDL_GetError()); break;
      case 1: require(SDL_MaximizeWindow(window), SDL_GetError()); break;
      case 2: require(SDL_RestoreWindow(window), SDL_GetError()); break;
      case 3: [nativeWindowOf(*host) orderFront:nil]; break;
      case 4: require(SDL_ShowWindow(window), SDL_GetError()); break;
      case 5: require(SDL_HideWindow(window), SDL_GetError()); break;
      case 6: require(SDL_RaiseWindow(window), SDL_GetError()); break;
      default: require(false, "unknown window operation");
      }
      return 1;
    }
  });
}
// Screen points, top-left origin; the window's content area.
YORE_EXPORT int ys_window_set_rect(uint32_t w, int x, int y, int width, int height) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      require(width > 0 && height > 0, "invalid window size");
      SDL_Window *window = windowOf(w);
      auto host = get<MetalHost>(w);
      host->holdResizeTo(width, height);
      require(SDL_SetWindowPosition(window, x, y), SDL_GetError());
      require(SDL_SetWindowSize(window, width, height), SDL_GetError());
      host->geometry();
      return 1;
    }
  });
}
// out: x, y, width, height of the content area, screen points.
YORE_EXPORT int ys_window_rect(uint32_t w, double *out, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    require(out && bytes >= 4 * sizeof(double), "short window rect");
    SDL_Window *window = windowOf(w);
    int x = 0, y = 0, width = 0, height = 0;
    require(SDL_GetWindowPosition(window, &x, &y), SDL_GetError());
    require(SDL_GetWindowSize(window, &width, &height), SDL_GetError());
    out[0] = x;
    out[1] = y;
    out[2] = width;
    out[3] = height;
    return 1;
  });
}
// out: the window's display bounds (x, y, width, height), its usable bounds
// (less the menu bar and Dock), the window's display scale, and, when the
// caller has room for a tenth value, the screen's highest refresh rate in Hz
// (0 when unknown). An adaptive (ProMotion) screen reports its maximum.
YORE_EXPORT int ys_window_display(uint32_t w, double *out, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    require(out && bytes >= 9 * sizeof(double), "short window display");
    SDL_Window *window = windowOf(w);
    const SDL_DisplayID display = SDL_GetDisplayForWindow(window);
    require(display, SDL_GetError());
    SDL_Rect bounds{}, usable{};
    require(SDL_GetDisplayBounds(display, &bounds), SDL_GetError());
    require(SDL_GetDisplayUsableBounds(display, &usable), SDL_GetError());
    const float scale = SDL_GetWindowDisplayScale(window);
    require(scale > 0, SDL_GetError());
    const int values[8] = {bounds.x, bounds.y, bounds.w, bounds.h,
                           usable.x, usable.y, usable.w, usable.h};
    for (int i = 0; i < 8; i++) out[i] = values[i];
    out[8] = scale;
    if (bytes >= 10 * sizeof(double)) {
      double hz = 0;
      NSWindow *nativeWindow = (__bridge NSWindow *)SDL_GetPointerProperty(
          SDL_GetWindowProperties(window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
      if (nativeWindow.screen) hz = (double)nativeWindow.screen.maximumFramesPerSecond;
      if (hz <= 0) {
        const SDL_DisplayMode *mode = SDL_GetCurrentDisplayMode(display);
        if (mode) hz = mode->refresh_rate;
      }
      out[9] = hz > 0 ? hz : 0;
    }
    return 1;
  });
}
// The title the Dock and the Window menu show (UTF-8, no NUL).
YORE_EXPORT int ys_window_set_title(uint32_t w, const uint8_t *title, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    require(title || !bytes, "missing window title");
    const std::string text(reinterpret_cast<const char *>(title), bytes);
    require(text.find('\0') == std::string::npos, "window title contains NUL");
    require(SDL_SetWindowTitle(windowOf(w), text.c_str()), SDL_GetError());
    return 1;
  });
}
// Keeps `w` above `parent` (0: none) and moving with it; `modal` blocks the
// parent's input while `w` shows, and needs a parent.
YORE_EXPORT int ys_window_set_parent(uint32_t w, uint32_t parent, int modal) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(w);
    std::shared_ptr<MetalHost> owner = parent ? get<MetalHost>(parent) : nullptr;
    require(!modal || owner, "a modal window needs a parent");
    require(!owner || owner->app == host->app, "parent window of another app");
    for (MetalHost *above = owner.get(); above; above = above->parentHost)
      require(above != host.get(), "a window cannot be parented under itself");
    if (!modal) require(SDL_SetWindowModal(host->window, false), SDL_GetError());
    require(SDL_SetWindowParent(host->window, owner ? owner->window : nullptr), SDL_GetError());
    host->setParentHost(owner.get());
    if (modal) require(SDL_SetWindowModal(host->window, true), SDL_GetError());
    return 1;
  });
}
YORE_EXPORT int ys_host_text_input_active(uint32_t h) noexcept {
  return mainBoundary<int>(-1, [&] { return SDL_TextInputActive(get<MetalHost>(h)->window) ? 1 : 0; });
}
YORE_EXPORT int ys_host_text_input(uint32_t h, int enabled, const double *values, size_t n) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(h);
    if (!enabled) {
      if (SDL_TextInputActive(host->window)) require(SDL_StopTextInput(host->window), SDL_GetError());
      return 1;
    }
    if (n == 0) {
      require(SDL_SetTextInputArea(host->window, nullptr, 0), SDL_GetError());
    } else {
      require(values && n >= 4 * sizeof(double), "short text input rectangle");
      SDL_Rect rect{int(values[0]), int(values[1]), std::max(1, int(values[2])), std::max(1, int(values[3]))};
      require(SDL_SetTextInputArea(host->window, &rect, 0), SDL_GetError());
    }
    if (!SDL_TextInputActive(host->window)) require(SDL_StartTextInput(host->window), SDL_GetError());
    return 1;
  });
}
YORE_EXPORT int ys_host_file_export(uint32_t h, const uint8_t *name, size_t nameBytes,
                                    const uint8_t *bytes, size_t count) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      NSString *filename = [[NSString alloc] initWithBytes:name length:nameBytes encoding:NSUTF8StringEncoding];
      require(filename != nil, "invalid export filename");
      NSData *data = [NSData dataWithBytes:bytes length:count];
      return [host->fileDrag beginFile:filename data:data] ? 1 : 0;
    }
  });
}
YORE_EXPORT int ys_host_files_export(uint32_t h, const uint8_t *metadata, size_t metadataSize,
                                     const uint8_t *bytes, size_t count) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      NSData *json = [NSData dataWithBytes:metadata length:metadataSize];
      id entries = [NSJSONSerialization JSONObjectWithData:json options:0 error:nil];
      require([entries isKindOfClass:[NSArray class]], "invalid export metadata");
      size_t offset = 0;
      std::function<NSArray *(NSArray *, unsigned)> decode = [&](NSArray *items, unsigned depth) -> NSArray * {
        require(depth < 256, "export tree is too deep");
        NSMutableArray *result = [NSMutableArray array];
        for (id entry in items) {
          require([entry isKindOfClass:[NSDictionary class]], "invalid export entry");
          NSString *name = entry[@"name"];
          require([name isKindOfClass:[NSString class]], "invalid export name");
          id children = entry[@"children"];
          if (children) {
            require([children isKindOfClass:[NSArray class]] && !entry[@"size"], "invalid export directory");
            [result addObject:@{@"name": name, @"children": decode(children, depth + 1)}];
          } else {
            NSNumber *size = entry[@"size"];
            require([size isKindOfClass:[NSNumber class]], "invalid export size");
            double length = size.doubleValue;
            require(length >= 0 && length <= count - offset && length == (size_t)length, "invalid export span");
            [result addObject:@{@"name": name, @"data": [NSData dataWithBytes:bytes + offset length:(size_t)length]}];
            offset += (size_t)length;
          }
        }
        return result;
      };
      NSArray *files = decode(entries, 0);
      require(offset == count, "unclaimed export bytes");
      return [host->fileDrag beginEntries:files] ? 1 : 0;
    }
  });
}
YORE_EXPORT int ys_host_file_export_pending(uint32_t h) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(h);
    if ([host->fileDrag pending]) return 1;
    NSString *failure = [host->fileDrag failure];
    require(failure == nil, failure ? failure.UTF8String : "file export failed");
    return 0;
  });
}

// Print a finished PDF: the macOS print panel as a sheet on the desktop's
// window, or, with a destination path, the job saved to that file with no
// panel (tests). 1 once started; poll ys_host_print_status.
YORE_EXPORT int ys_host_print_pdf(uint32_t h, const uint8_t *pdf, size_t count,
                                  const uint8_t *title, size_t titleBytes,
                                  const uint8_t *destination, size_t destinationBytes,
                                  int landscape) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      require(pdf && count > 0, "missing print document");
      NSString *name = [[NSString alloc] initWithBytes:title length:titleBytes encoding:NSUTF8StringEncoding];
      NSString *path = [[NSString alloc] initWithBytes:destination length:destinationBytes encoding:NSUTF8StringEncoding];
      require(name != nil && path != nil, "invalid print title or destination");
      NSData *data = [NSData dataWithBytes:pdf length:count];
      BOOL started = [host->print printPdf:data title:name landscape:landscape != 0 destination:path];
      require(started, [host->print failure].UTF8String ?: "print failed");
      return 1;
    }
  });
}
// 2 while the panel is showing, 1 once printed, 0 when the user cancelled.
YORE_EXPORT int ys_host_print_status(uint32_t h) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto host = get<MetalHost>(h);
    if ([host->print pending]) return 2;
    NSString *failure = [host->print failure];
    require(failure == nil, failure ? failure.UTF8String : "print failed");
    return [host->print completed] ? 1 : 0;
  });
}

// Open and Save panels (../macos/file-panels.mm): a sheet on host `h`'s
// window, or a free-standing panel when `h` is 0. `json` is the request. 1
// once started; poll ys_host_file_panel_status. One panel at a time.
YORE_EXPORT int ys_host_file_panel_open(uint32_t h, const uint8_t *json, size_t bytes) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      NSWindow *window = nil;
      if (h) {
        auto host = get<MetalHost>(h);
        window = (__bridge NSWindow *)SDL_GetPointerProperty(
            SDL_GetWindowProperties(host->window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
        require(window, "native window unavailable");
      }
      require(json && bytes > 0, "missing file panel request");
      YoreFilePanels *panels = [YoreFilePanels shared];
      BOOL started = [panels openRequest:[NSData dataWithBytes:json length:bytes] window:window];
      require(started, panels.failure.UTF8String ?: "file panel failed");
      return 1;
    }
  });
}
// 0 while the panel shows; 1 once picked, `out` holding NUL-terminated JSON
// {"paths":[...]}; 2 once cancelled. 3 when picked but `out` is too small:
// its first four bytes hold the size needed (little-endian) and the outcome
// waits for the next call. 1 and 2 free the slot for the next panel.
YORE_EXPORT int ys_host_file_panel_status(uint8_t *out, size_t cap) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      YoreFilePanels *panels = [YoreFilePanels shared];
      int state = [panels state];
      require(state != -2, "no file panel is open");
      if (state == 0) return 0;
      if (state == 2) {
        [panels finish];
        return 2;
      }
      NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"paths": [panels paths]}
                                                     options:0
                                                       error:nil];
      require(json != nil, "file panel paths are not encodable");
      size_t needed = json.length + 1;
      if (!out || cap < needed) {
        require(out && cap >= 4 && needed <= UINT32_MAX, "file panel result buffer too small");
        uint32_t size = uint32_t(needed);
        for (int i = 0; i < 4; i++) out[i] = uint8_t(size >> (8 * i));
        return 3;
      }
      std::memcpy(out, json.bytes, json.length);
      out[json.length] = 0;
      [panels finish];
      return 1;
    }
  });
}
// Closes the showing panel as if the user cancelled it; keep polling the
// status for the outcome. 1 when a panel was showing, else 0.
YORE_EXPORT int ys_host_file_panel_cancel() noexcept {
  return mainBoundary<int>(-1, [&] {
    YoreFilePanels *panels = [YoreFilePanels shared];
    if ([panels state] != 0) return 0;
    [panels cancel];
    return 1;
  });
}
// Moves `path` to the Trash; writes its path there (UTF-8, no NUL) to `out`
// and returns its length.
YORE_EXPORT int ys_host_trash(const uint8_t *path, size_t pathBytes, uint8_t *out,
                              size_t cap) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      NSString *item = [[NSString alloc] initWithBytes:path length:pathBytes encoding:NSUTF8StringEncoding];
      require(item != nil && item.length > 0, "invalid path to trash");
      NSString *failure = nil;
      NSString *trashed = [[YoreFilePanels shared] trash:item failure:&failure];
      require(trashed != nil, failure ? failure.UTF8String : "move to trash failed");
      const char *bytes = trashed.UTF8String;
      size_t length = std::strlen(bytes);
      require(out && cap >= length && length <= INT32_MAX, "trash result buffer too small");
      std::memcpy(out, bytes, length);
      return int(length);
    }
  });
}

template <typename Query>
static int setTextGeometry(uint32_t h, Query query, bool active) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      if (!active) { [host->textAccessibility setGeometry:nil]; [host->textAccessibility setHit:nil]; return 1; }
      NSWindow *window = (__bridge NSWindow *)SDL_GetPointerProperty(SDL_GetWindowProperties(host->window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
      require(window, "native window unavailable");
      __weak NSView *view = window.contentView;
      // boundary's C++ lambda captures parameters by reference. Give the
      // escaping Objective-C block its own value, not that stack reference.
      auto callback = query;
      [host->textAccessibility setGeometry:^BOOL(uint64_t token, uint64_t revision, NSRange range, NSRect *frame) {
        NSView *current = view;
        if (!NSThread.isMainThread || !current.window) return NO;
        double rect[4] = {};
        if (callback(0, token, revision, range.location, NSMaxRange(range), rect) != 1) return NO;
        for (double value : rect) if (!std::isfinite(value)) return NO;
        if (rect[2] < 0 || rect[3] < 0) return NO;
        NSRect local = NSMakeRect(rect[0], rect[1], rect[2], rect[3]);
        if (!current.isFlipped) local.origin.y = current.bounds.size.height - NSMaxY(local);
        *frame = [current.window convertRectToScreen:[current convertRect:local toView:nil]];
        return YES;
      }];
      [host->textAccessibility setHit:^BOOL(uint64_t token, uint64_t revision, NSPoint point, NSRange *range) {
        NSView *current = view;
        if (!NSThread.isMainThread || !current.window) return NO;
        NSPoint local = [current convertPoint:[current.window convertPointFromScreen:point] fromView:nil];
        if (!current.isFlipped) local.y = current.bounds.size.height - local.y;
        double result[4] = {};
        if (callback(1, token, revision, local.x, local.y, result) != 1) return NO;
        double start = result[0], end = result[1];
        if (!std::isfinite(start) || !std::isfinite(end) || start < 0 || end < start || end > 9007199254740991.0 || floor(start) != start || floor(end) != end) return NO;
        *range = NSMakeRange(start, end - start);
        return YES;
      }];
      return 1;
    }
  });
}
YORE_EXPORT int ys_host_text_geometry(uint32_t h, YoreTextGeometry query) noexcept {
  return setTextGeometry(h, query, query != nullptr);
}
YORE_EXPORT int ys_host_text_geometry_context(uint32_t h, YoreTextGeometryContext query, void *context) noexcept {
  return setTextGeometry(h, [query, context](double kind, double token, double revision, double first, double second, double *result) {
    return query(kind, token, revision, first, second, result, context);
  }, query != nullptr);
}
namespace {
bool validAccessibleNode(id node, int depth) {
  if (depth > 256 || ![node isKindOfClass:NSDictionary.class]) return false;
  NSDictionary *n = node;
  if (![n[@"id"] isKindOfClass:NSNumber.class] || ![n[@"role"] isKindOfClass:NSString.class] ||
      ![n[@"name"] isKindOfClass:NSString.class] || ![n[@"children"] isKindOfClass:NSArray.class])
    return false;
  double identity = [n[@"id"] doubleValue];
  if (!(identity >= 0 && identity <= 9007199254740991.0 && floor(identity) == identity)) return false;
  for (NSString *key in @[ @"value", @"description" ])
    if (n[key] && ![n[key] isKindOfClass:NSString.class]) return false;
  for (id child in n[@"children"])
    if (!validAccessibleNode(child, depth + 1)) return false;
  return true;
}
}  // namespace

/** Measures an accessible element's frame on demand: `query(root, widget,
 *  out)` writes [left, top, width, height] and returns 1; null removes it. */
template <typename Query>
static int setAccessibleFrames(uint32_t h, Query query, bool active) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      if (!active) { [host->accessibilityTree setFrame:nil]; return 1; }
      auto callback = query;
      [host->accessibilityTree setFrame:^BOOL(uint64_t root, uint64_t widget, NSRect *frame) {
        double rect[4] = {};
        if (callback(root, widget, rect) != 1) return NO;
        for (double value : rect) if (!std::isfinite(value)) return NO;
        if (rect[2] < 0 || rect[3] < 0) return NO;
        *frame = NSMakeRect(rect[0], rect[1], rect[2], rect[3]);
        return YES;
      }];
      return 1;
    }
  });
}
YORE_EXPORT int ys_host_accessibility_frames(uint32_t h, YoreAccessibleFrame query) noexcept {
  return setAccessibleFrames(h, query, query != nullptr);
}
YORE_EXPORT int ys_host_accessibility_frames_context(uint32_t h, YoreAccessibleFrameContext query, void *context) noexcept {
  return setAccessibleFrames(h, [query, context](double root, double widget, double *result) {
    return query(root, widget, result, context);
  }, query != nullptr);
}
/** The desktop's accessibility tree (accessibility-tree.h): a JSON array of
 *  `{ root, nodes }`; an empty buffer clears it. */
YORE_EXPORT int ys_host_accessibility_tree(uint32_t h, const uint8_t *json, size_t count) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      if (!count) { [host->accessibilityTree clear]; return 1; }
      require(json, "missing accessibility tree");
      id parsed = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:json length:count] options:0 error:nil];
      require([parsed isKindOfClass:NSArray.class], "invalid accessibility tree");
      for (id root in (NSArray *)parsed) {
        require([root isKindOfClass:NSDictionary.class] && [root[@"root"] isKindOfClass:NSNumber.class] &&
                    [root[@"nodes"] isKindOfClass:NSArray.class],
                "invalid accessibility root");
        for (id node in root[@"nodes"]) require(validAccessibleNode(node, 0), "invalid accessibility node");
      }
      [host->accessibilityTree applyRoots:parsed];
      return 1;
    }
  });
}
YORE_EXPORT int ys_host_text_accessibility(uint32_t h, const uint8_t *json, size_t count) noexcept {
  return mainBoundary<int>(-1, [&] {
    @autoreleasepool {
      auto host = get<MetalHost>(h);
      if (!count) { [host->textAccessibility clear]; return 1; }
      require(json, "missing accessibility snapshot");
      id parsed = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:json length:count] options:0 error:nil];
      require([parsed isKindOfClass:NSDictionary.class], "invalid accessibility snapshot");
      NSDictionary *state = parsed;
      require([state[@"text"] isKindOfClass:NSString.class] && [state[@"label"] isKindOfClass:NSString.class], "invalid accessibility text");
      for (NSString *key in @[@"token", @"revision", @"anchor", @"focus", @"left", @"top", @"width", @"height", @"readOnly", @"protected", @"composing", @"multiline"])
        require([state[key] isKindOfClass:NSNumber.class] && std::isfinite([state[key] doubleValue]), "invalid accessibility number");
      for (NSString *key in @[@"token", @"revision"]) {
        double value = [state[key] doubleValue];
        require(value >= 0 && value <= 9007199254740991.0 && floor(value) == value, "invalid accessibility identity");
      }
      NSString *text = state[@"text"];
      double anchor = [state[@"anchor"] doubleValue], focus = [state[@"focus"] doubleValue];
      require(anchor >= 0 && focus >= 0 && anchor <= text.length && focus <= text.length && floor(anchor) == anchor && floor(focus) == focus, "invalid accessibility selection");
      require([state[@"selections"] isKindOfClass:NSArray.class] && [state[@"selections"] count] > 0, "invalid accessibility selections");
      NSMutableArray<NSValue *> *selections = [NSMutableArray new];
      for (id pair in state[@"selections"]) {
        require([pair isKindOfClass:NSArray.class] && [pair count] == 2 && [pair[0] isKindOfClass:NSNumber.class] && [pair[1] isKindOfClass:NSNumber.class], "invalid accessibility range");
        double a = [pair[0] doubleValue], b = [pair[1] doubleValue];
        require(std::isfinite(a) && std::isfinite(b) && a >= 0 && b >= 0 && a <= text.length && b <= text.length && floor(a) == a && floor(b) == b, "invalid accessibility range bounds");
        [selections addObject:[NSValue valueWithRange:NSMakeRange(std::min(a, b), std::abs(b-a))]];
      }
      require(NSEqualRanges(selections.firstObject.rangeValue, NSMakeRange(std::min(anchor, focus), std::abs(focus-anchor))), "accessibility primary range mismatch");
      NSMutableArray<NSValue *> *lines = nil;
      require(state[@"lines"] == NSNull.null || [state[@"lines"] isKindOfClass:NSArray.class], "invalid accessibility lines");
      if (state[@"lines"] != NSNull.null) {
        lines = [NSMutableArray new];
        double previous = 0;
        for (id pair in state[@"lines"]) {
          require([pair isKindOfClass:NSArray.class] && [pair count] == 2 && [pair[0] isKindOfClass:NSNumber.class] && [pair[1] isKindOfClass:NSNumber.class], "invalid accessibility line");
          double a = [pair[0] doubleValue], b = [pair[1] doubleValue];
          require(std::isfinite(a) && std::isfinite(b) && a == previous && b >= a && b <= text.length && floor(a) == a && floor(b) == b, "invalid accessibility line bounds");
          [lines addObject:[NSValue valueWithRange:NSMakeRange(a, b-a)]];
          previous = b;
        }
        require(lines.count > 0 && previous == text.length, "incomplete accessibility lines");
      }
      NSWindow *window = (__bridge NSWindow *)SDL_GetPointerProperty(SDL_GetWindowProperties(host->window), SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
      require(window, "native window unavailable");
      NSView *view = window.contentView;
      NSRect local = NSMakeRect([state[@"left"] doubleValue], [state[@"top"] doubleValue], [state[@"width"] doubleValue], [state[@"height"] doubleValue]);
      require(local.size.width >= 0 && local.size.height >= 0, "invalid accessibility frame");
      if (!view.isFlipped) local.origin.y = view.bounds.size.height - NSMaxY(local);
      NSRect screen = [window convertRectToScreen:[view convertRect:local toView:nil]];
      [host->textAccessibility updateToken:[state[@"token"] unsignedLongLongValue] revision:[state[@"revision"] unsignedLongLongValue] label:state[@"label"] text:text selection:NSMakeRange(std::min(anchor, focus), std::abs(focus-anchor)) selections:selections lines:lines frame:screen multiline:[state[@"multiline"] boolValue] readOnly:[state[@"readOnly"] boolValue] protected:[state[@"protected"] boolValue] composing:[state[@"composing"] boolValue]];
      return 1;
    }
  });
}
