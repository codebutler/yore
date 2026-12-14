# AppKit-driven native loop: design

Status: design only, nothing implemented. Date: 2026-12-14.

Scope: the macOS native apps (Bun JIT, Bun `--compile`, Bun `--compile --aot`,
and ScriptC), which draw with Skia/Metal over FFI and use SDL3 for windows and
input. The browser host is out of scope. It keeps `requestAnimationFrame`, and
this design keeps its contract unchanged (§6).

## Summary

Today the JavaScript loop owns the main thread and polls AppKit. That costs
us three things:

- Input waits for the next poll: mean 4.7–5.2 ms measured here with the 8 ms
  idle check.
- Presents are paced by JavaScript timers, not by the display, so their phase
  drifts.
- AppKit's own nested loops (OS live resize, zoom animation, menu tracking)
  run with no JavaScript, so nothing redraws during them.

**Recommendation.** Put the main thread to sleep in AppKit's run loop, not in
JavaScript's, while keeping JavaScript the dispatcher:

1. **On stock Bun, today:** when Bun's own loop goes idle on the main thread,
   a native wait takes over. It runs `CFRunLoopRunInMode` until Bun's next
   timer is due, with Bun's kqueue fd as a run-loop source. A small dylib
   installs the wait by rebinding Bun's `kevent64` import slot
   (fishhook-style). No fork is needed. A probe proves that it works on Bun
   1.4.2, under both JIT and `--compile` (§3.4):
   - Bun timers, workers, sockets and threadsafe callbacks keep their
     latency.
   - AppKit timers, display links and the main dispatch queue now run while
     JavaScript idles.
   - An event posted to AppKit reaches JavaScript in 0.10–0.13 ms (p50),
     against 4.7–5.0 ms with the 8 ms poll.
2. **The durable form** is the same native wait called through a one-function
   idle-wait hook in a `codebutler/bun` fork, like GLib's
   `g_main_context_set_poll_func`. The fork replaces the import-slot
   rebinding, and its patch is about 20 lines in usockets'
   `us_loop_run_bun_tick`.
3. **On ScriptC**, add the same seam to its loop: `poll(2)` at
   `packages/runtime/src/scr_async.c:6080` in `codebutler/scriptc` becomes an
   installable poll function. ScriptC is Eric's fork, so this is cheap.
4. **A per-window display link drives frames.** `NSView`
   `displayLinkWithTarget:selector:` follows the window's screen and adapts
   to ProMotion. Its tick wakes JavaScript, which advances the existing
   `ManualUiScheduler` to the link's target time and draws. The link runs
   only while something needs a frame.
5. **Nested loops get synchronous redraw** from native callbacks: an SDL event
   watch on resize and expose, the display link in common modes, and an
   `NSWindowWillMiniaturize` observer. These call straight into JavaScript.
   That is safe only inside a JavaScript-initiated FFI call, which is where
   AppKit's nested loops run. A native depth flag enforces it (§3.5, risk 1).
   - `bun:jsc`'s `drainMicrotasks()` works inside such a callback (measured),
     so the draw path can settle promises.
   - Worker messages, timers and I/O still wait until the nested loop ends.
     That is an honest gap (§5.4).

Some of symptom (a) is probably not a loop-ownership problem: the maximize
and restore stretch in the default (Yore-gesture) mode involves no AppKit
nested loop. Slice 1 measures and fixes it in today's loop, before any
inversion (§2).

## 1. Today's loop

There are three loops, all owned by JavaScript.

- **`runStandaloneApp`** (`shell/platforms/macos-app/window.ts:505`) runs every
  packaged Bun app and ScriptC app (`launch.ts`,
  `scripts/native/scriptc/standalone/bun-launcher.ts` →
  `runPackagedAppOn` → `presentPackage`).
  - A turn runs `advanceScheduler`, then `host.pump()`
    (`sdk/system/windows/internal/native-window-host.ts:982`), then
    `menuBar.refresh`.
  - `pump()` does four things in order:
    1. Reads OS events: `SDL_PollEvent`, which drives
       `nextEventMatchingMask:untilDate:distantPast`
       (`sdk/platform/native/yore-native/src/skia/metal.rs:1020`).
    2. Reconciles frame state onto each OS window (`reconcile`, line 895).
    3. Observes the OS size.
    4. Draws and presents.
  - Busy turns are spaced by `nextTurnDue` at one display period (from
    `NSScreen.maximumFramesPerSecond`, `metal.rs:4089`). They use
    `setImmediate` when the wait is under 1.5 ms
    (`shell/platforms/macos-app/loop-pacing.ts`).
  - Idle turns use `waitWhileIdle`. Every `IDLE_CHECK_MS` = 8 ms it asks
    `host.pending()` (`ys_app_pending`, `metal.rs:2576`). Every 250 ms it runs
    a whole turn. Scheduled work and renderer invalidation wake it at once
    (`createLoopWake`).
- **`runStandaloneWindow`** (`window.ts:152`), used by the ScriptC Calc
  window, polls with whole turns every 16.7 ms (`IDLE_POLL_MS`).
- **The desktop** (`scripts/native/desktop.ts`) pumps from `setInterval(4)`.
  It advances the scheduler only while fewer than two frames are in flight.

The comment at the top of `loop-pacing.ts` and FIXES §8 explain why input is
polled. AppKit's event thread queues window-server events in-process, and
the main run loop is not running while JavaScript waits in Bun's kqueue, so
nothing signals Bun. Four routes were tried and failed: kqueue on the CGS
event port, arming every mach port, CGEventSource counters, and event taps
(TCC). Bun exposes neither its loop fd nor its timer deadline (§3.1).

On the GPU side (`metal.rs`):

- `CAMetalLayer` uses `displaySyncEnabled = YES`.
- At most two frames are in flight. `ys_frame_acquire` refuses a third at
  `metal.rs:3055` ("presentation backpressure"), and the renderer skips the
  draw (`skia-window-renderer.ts`, `inFlight >= 2`).
- A presented handler records `presentedTime` (`metal.rs:3527`) into
  `status.presentedAt`.
- `ys_window_set_rect` and `ys_host_resize` hold the resize in a
  `CATransaction` with `presentsWithTransaction = YES`
  (`hold_resize`, `metal.rs:749`). The hold commits with the next present,
  or after `RESIZE_HOLD_SECONDS` = 0.1 s (`metal.rs:49`, expiry at line
  853). This is FIXES §12's fix, which took ScreenCaptureKit-measured scaled
  frames from 57 of 158 to 0 of 172.

## 2. The symptoms, and what inversion fixes

| Symptom | Mode | Likely cause (hypothesis, unmeasured) | Fixed by | Measurement |
|---|---|---|---|---|
| Maximize/restore shows stretched old content | Default (Yore gestures): maximize is `setRect(record, usable)` (`native-window-host.ts:907–915`), no AppKit zoom, no nested loop | The 0.1 s hold expires before a present. Possible reasons: the draw was skipped (`inFlight >= 2`, a refused present, `holdsFirstFrame`), the relayout at the new size took over 100 ms, or the desktop's pump did not advance the scheduler that turn | **Today's loop (slice 1).** Hold until the matching present, not a fixed timeout; on a `setRect` turn wait for a free drawable rather than skip | `YORE_NATIVE_RESIZE_TRACE=1` expiry lines; ScreenCaptureKit scaled-frame count (`perf/rs/cap`, FIXES §12) |
| Same | `YORE_NATIVE_OS_DRAG=1`: `os.maximize()` is AppKit `zoom:`, whose frame animation runs inside AppKit | No JavaScript runs during the animation | **Inversion (slice 4)**: synchronous redraw from `windowDidResize` | Same, plus frames presented during the animation |
| Minimize goes blank before the genie | Both | Present ordering: the frame state turns minimized first, and a frame drawn in that state (or a Yore minimize effect) is presented before `os.minimize()` (`native-window-host.ts:902`) lets AppKit snapshot the window | **Today's loop (slice 1)**: miniaturize first, apply the minimized paint after event 29 (did-miniaturize). **Slice 4** adds a native `NSWindowWillMiniaturize` observer that guarantees a complete last present | A present log with timestamps around `miniaturize:`; ScreenCaptureKit capture of the genie's first frame |
| Presents drift in phase with the display | All | Turns are timed by JavaScript timers at a period, not by vsync | **Inversion (slice 3)**: display link | presented time − nearest vsync (§7, slice 0) |
| Input latency | All | 8 ms idle poll; busy turns wait up to a period | **Inversion (slice 2)** | `perf/wake/poster` + `eventsReadAt` |

The table separates what is a bug in today's loop from what needs the loop
turned around. Doing slice 1 first means the inversion work is not credited,
or blamed, for fixes it did not make.

## 3. Integrating Bun's loop with AppKit

### 3.1 What Bun gives us (read-only reading of Bun 1.4.2)

Source: a read-only sparse clone at
`/Users/eric/Code/standalone-check/perf/appkit-loop/bun-src`.

- **No loop fd.** `uv_backend_fd` aborts: `src/jsc/bindings/uv-posix-stubs.c:31`
  calls `__bun_throw_not_implemented`. The binary exports no `us_loop_*`
  symbols.
- **The idle wait is one call.** `packages/bun-usockets/src/eventing/epoll_kqueue.c`
  (around lines 466–550), in `us_loop_run_bun_tick`:
  - `loop->fd = kqueue()`.
  - Wakeups arrive as `EVFILT_MACHPORT` / `EVFILT_USER` on that kqueue.
  - Bun waits with `bun_kevent64_wait(fd, NULL, 0, events, 1024, flags,
    timeout)`. `flags` is `KEVENT_FLAG_IMMEDIATE` unless the loop will idle,
    and the timeout comes from Bun's timer heap (`timer::All::get_timeout`).
  - Registrations are a different call: `kevent64(kqfd, changes, n, changes,
    n, KEVENT_FLAG_ERROR_EVENTS, NULL)` (line 619).
- **The heap is closed during the wait.** Before waiting, Bun calls
  `Bun__JSC_onBeforeWait` and `mi_on_thread_idle_start()`: "nothing may touch
  our heaps until the matching _end". So no JavaScript and no Bun allocation
  may run on the main thread inside the wait. This shapes everything below.
- **Threadsafe callbacks are ordinary Bun tasks.** A threadsafe `JSCallback`
  calls `ScriptExecutionContext::postTaskTo`
  (`src/jsc/bindings/JSCFFIBridge.cpp:58`), which wakes the kqueue. Posting
  one allocates on the calling thread, so it must not be posted from the
  main thread during the wait.
- **The binary.** It imports `kevent64` from libSystem through its GOT. It is
  arm64 (not arm64e, so no pointer authentication on the slot) and signed
  with the hardened runtime (`flags=0x10000(runtime)`).

### 3.2 Prior art

- **Electron.** Node's libuv loop is polled by a separate embed thread on
  `uv_backend_fd` (`node_bindings_mac`). On readiness it posts `uv_run(NOWAIT)`
  to the main thread, which runs Chromium's `MessagePumpNSApplication`, a
  real `[NSApp run]` with work sources in common modes. This needs the
  backend fd and timeout, which stock Bun does not expose.
- **Chromium and Qt.** The toolkit owns the CFRunLoop, and the embedder's
  timers and sockets become CF sources: Chromium's work source,
  `QCocoaEventDispatcher`. Nested loops keep running the toolkit's sources
  because they are in common modes.
- **GLib.** `g_main_context_set_poll_func` swaps the blocking wait for one the
  embedder supplies, which is how GTK-on-Quartz sleeps in CFRunLoop. Option E
  copies it.
- **Flutter macOS and Tauri.** AppKit owns the main thread; the engine runs
  elsewhere (Flutter's UI thread, Tauri's Rust async runtime) and hops to the
  main thread to touch windows. Flutter blocks the platform thread in a
  resize synchronizer until a frame of the new size arrives.
- **Deno.** It has the same limitation as Bun. Desktop projects on Deno FFI
  (winit/SDL bindings) poll `pump_events` from JavaScript, as we do today.

### 3.3 Options

| | Approach | Bun change | Verdict |
|---|---|---|---|
| A | Poll AppKit from JavaScript (today) | None | Input latency, no vsync, nothing in nested loops |
| B | Alternate: when idle, JavaScript calls `CFRunLoopRunInMode` through FFI | None | Bun timers, workers, I/O and promises all stall for the whole call (measured, §3.4 cf-direct). Rejected |
| C | JavaScript off the main thread: AppKit's `[NSApp run]` owns main, the UI kernel runs in a worker | None, but every window call hops threads | Flutter's model. Conflicts with the native-apps-in-workers spec, which keeps layout, paint, focus and input on main. Every `NSWindow`/SDL call becomes a cross-thread round trip, and resize needs a synchronizer. Large and risky. Rejected for now |
| D | **Rebind Bun's `kevent64` slot**: Bun's idle wait on main becomes a CFRunLoop wait (§3.5) | None (a dylib patches the import at startup) | **Works** (§3.4). Fragile across Bun versions. Recommended as the bridge, with a startup self-check and a polling fallback |
| E | **`codebutler/bun` idle-wait hook**: `Bun__setMainIdleWait(fn)`, called in place of `bun_kevent64_wait` when the loop will idle on main, with (kqueue fd, timeout) | ~20-line fork patch | The durable form of D: same native wait, no import patching. Recommended once D has proven the wait in the app |
| F | **ScriptC poll seam**: `scr_loop_set_poll_fn(fn)` replaces `poll(fds, nfds, timeout)` at `scr_async.c:6080` | Small `codebutler/scriptc` patch | Recommended. ScriptC hands over its fds (events, net, dgram, watch, ffi, children, workers), and the native wait adds each as a `CFFileDescriptor` |

The native wait is one function in `yore-native` (proposed
`ys_loop_wait(fds, nfds, timeout_ms)`), used by D, E and F. Only how it gets
called differs.

### 3.4 Experiments

Location: `/Users/eric/Code/standalone-check/perf/appkit-loop/probe/`.

- `probe.m` is a dylib with the hook, the probes and a display link. Build
  it with `./build.sh`.
- `run.ts` is the driver: `bun run.ts <cf-direct|baseline|hooked>`. Built
  with `bun build --compile run.ts` and run with `PROBE_LIB=<dylib>`, it
  covers `--compile`.

Environment: Apple Silicon. Bun 1.4.2 is arm64 with the hardened runtime.
`p_app_init` creates an accessory-policy `NSApplication` with no window. The
host was loaded: load average 13.7–35 when sampled, not recorded per run.
Baseline and hooked ran interleaved, two pairs each under JIT and under
`--compile`.

**cf-direct (option B, and the rules for direct callbacks inside a nested
loop).** JavaScript called `CFRunLoopRunInMode` for 0.5 s, and a CFRunLoop
timer called a non-threadsafe `JSCallback` 31 times inside it.

- The direct callbacks ran synchronously, on time.
- Promise reactions and `queueMicrotask` queued by callback #1 ran only when
  callback #2 called `drainMicrotasks()` from `bun:jsc`, at 44 ms. So
  microtasks do not drain on their own inside a direct callback, but an
  explicit drain works.
- The worker reply, `setTimeout(0)` and a `fetch` to the same process all
  waited until the call returned (516–517 ms).

**baseline vs hooked** (p50, ms, unless noted):

| Measurement | Baseline JIT | Hooked JIT | Baseline `--compile` | Hooked `--compile` |
|---|---|---|---|---|
| Native 100 Hz CFRunLoop timer, fires per 1 s of idle JavaScript | 0 | 100 | 0 | 100 |
| `setTimeout(20)` lateness | 0.96 | 0.83 | — | 0.26 |
| `setTimeout(1)` lateness | 0.26 | 0.30 | — | 0.19 |
| Threadsafe `JSCallback` wake | 0.006 | 0.005 | — | 0.009 |
| `dispatch_async(main)` from another thread, served | 0 of 100 | 100 of 100, 0.013 | — | 100 of 100, 0.018 |
| Worker `postMessage` round trip | 0.089 | 0.097–0.117 | 0.070–0.198 | 0.110–0.131 |
| `fetch` to self (`Bun.serve`) | 0.29–0.35 | 0.34–0.37 | 0.30–1.04 | 0.35–0.37 |
| Posted NSEvent → drained by JavaScript | 4.7–5.0 (8 ms poll; mean 4.7–5.2, p90 8.5–9.3) | **0.10–0.13** (p90 0.15–0.17) | 3.8–5.0 (poll) | **0.11–0.13** |
| Display-link tick → JavaScript turn, after the vsync timestamp | no ticks reach JavaScript | 0.13–0.15 (p99 0.28–0.96) | none | 0.11–0.15 |
| Time left before the link's target at that point | — | 8.19 (at 120 Hz) | — | — |
| Idle CPU, nothing scheduled | 0.07–0.09% | 0.08–0.11% | 0.08–0.10% | 0.08–0.11% |
| CPU with a 100 Hz native timer firing | 0.04% | **1.10–1.24%** | 0.08–0.13% | 1.15–1.41% |

A dash means the row was not captured in that build's runs.

Hook stats (JIT, one run): 3025 idle waits. 809 ended because Bun's kqueue
became ready, 248 on Bun's timeout, and 1968 because another run-loop source
woke the thread. In an earlier run (1356 waits), the wrapper passed through
469 non-idle calls on the main thread and 198 off it.

Tails: the hooked input wake's p99 was 0.2–1.0 ms in most runs, but one
`--compile` run reached p99 15 ms and max 24 ms. That host's load average
was about 35 at the time, and the poll's own tail in the same pairs was
9–17 ms.

What the numbers mean:

- **Bun's loop survives the swap.** Timers, worker messages, sockets and
  threadsafe callbacks are within noise of baseline.
- **AppKit runs while JavaScript idles.** CF timers, the main dispatch queue
  and the display link now run; in baseline they never do.
- **The input wake is 40 times faster**, but the probe posted events with
  `-[NSApp postEvent:atStart:]` from a background thread. Real
  window-server events arriving on AppKit's event thread are not yet
  measured (risk 2).
- **A wake that returns to Bun costs 110–140 µs** of CPU (1.1–1.4% at
  100 Hz). The probe returns to Bun on every run-loop wake. The production
  wait must stay in CFRunLoop for wakes JavaScript does not care about
  (§3.5).

Two bugs in the first probe hook are constraints on the production wait, and
evidence for risk 3:

1. **Registrations must pass through.** Treating
   `kevent64(…, KEVENT_FLAG_ERROR_EVENTS, NULL)` (a registration with a NULL
   timeout) as an idle wait dropped events and made a `fetch` to self fail
   with `ECONNRESET`. The wait now takes over only calls with no changes, no
   flags, a result buffer and a non-zero timeout. That is exactly
   `bun_kevent64_wait`'s idle shape.
2. **A plain wakeup must count.** `CFRunLoopRunInMode(…, returnAfterSourceHandled
   = true)` ignores `CFRunLoopWakeUp`, which is all `postEvent:` from another
   thread does. The run went back to sleep until Bun's timeout: 257 ms mean
   input latency. A run-loop observer now stops the run at the
   `BeforeWaiting` after any `AfterWaiting`.

Not tested:

- **Bun `--compile --aot`** (the 1.4.6 canary; the binary was not at hand).
  Rerun the probe with it; pass means `rebound GOT slots: 1` and the same
  table.
- **A signed, packaged `.app`.** The hardened-runtime JIT binary did accept
  the `vm_protect` on its GOT page.
- **ScriptC** (option F is unbuilt).

### 3.5 The production wait

The native side (`yore-native`, proposed `src/skia/loop_wait.rs`, or
Objective-C in the same crate) keeps the probe's shape with these changes.

1. **Entry.** It takes over only Bun's idle wait on the main thread: no
   changes, no flags, events buffer present, timeout NULL or non-zero. Every
   other `kevent64` goes straight to libSystem. Under option E Bun calls the
   function directly, and the shape test disappears.
2. **Sources.** Bun's kqueue fd is a `CFFileDescriptor` read source in common
   modes, re-armed on each wait. The wait runs `CFRunLoopRunInMode(default,
   timeout)` in a loop until one of these:
   - Bun's fd is readable.
   - The timeout passes.
   - The native side sets `js_wanted`: input queued, a display-link tick due,
     an expose, a resize, a menu command, a file open.
   Wakes with none of these (an AppKit timer, a CA transaction) go back to
   sleep inside CFRunLoop without returning to Bun, so they avoid the
   110–140 µs round trip.
3. **Telling JavaScript.** When `js_wanted` ends the wait, JavaScript still
   needs a Bun task, but a threadsafe callback must not be posted from main
   during the wait (§3.1). The wait returns to Bun first, with an immediate
   `kevent64`, and the task is posted from a libdispatch thread, as the probe
   does (~10 µs extra). Under option E the hook can instead return "run the
   wake callback" and Bun calls it after `mi_on_thread_idle_end`, with no
   thread hop.
4. **Modes.** The idle wait runs the default mode. The display link, SDL's
   live-resize timer and the `CFFileDescriptor` are in common modes, so
   AppKit's own nested loops (event tracking, modal panels) service them too.
5. **No JavaScript in the wait (safety invariant).** Native code keeps a
   `js_depth` counter: incremented on entry to every FFI function JavaScript
   calls that can run AppKit (`ys_app_pump`, `ys_window_set_rect`,
   `ys_window_op`, `ys_host_resize`, menu popups, modal panels), decremented
   on exit.
   - A native callback that wants JavaScript (SDL event watch, display-link
     tick, notification observer) calls a direct `JSCallback` only when
     `js_depth > 0`, meaning JavaScript is on the stack below it and Bun's
     heap is open.
   - Otherwise it queues the work, sets `js_wanted` and returns. AppKit
     callbacks that fire from the idle wait's own `CFRunLoopRunInMode`
     (expose, occlusion, did-miniaturize, screen change) take this path.
   - Debug builds abort if a direct callback is attempted at depth 0.
   - **Re-entrancy is decided by the entry point, not the depth.** A
     live-resize loop inside `ys_app_pump` and a `windowDidResize` fired
     synchronously inside JavaScript's own `ys_window_set_rect` (called from
     `reconcile`, mid-turn) are both depth 1. So each FFI entry point
     declares whether a direct redraw may run beneath it:
     - Allowed: `ys_app_pump` (AppKit's nested loops start from the events
       it dispatches), `ys_window_op` for zoom and miniaturize, menu popups,
       modal panels.
     - Queued: `ys_window_set_rect` and `ys_host_resize`. The turn that
       called them draws next anyway, under the resize hold.

     A callback beneath a queued entry point records the work and returns;
     the outer turn serves it after the call returns.
6. **Self-check and fallback.** At startup the dylib rebinds and requires
   exactly one changed slot, a probe wait that returns on a CF timer, and
   Bun's version in a known list. If any check fails, the app keeps today's
   polling loop and logs `[native-loop] polling: <why>` once.

The JavaScript side is in `window.ts`. Behind `YORE_NATIVE_LOOP=appkit`,
`waitWhileIdle` stops checking every 8 ms and simply awaits the loop wake,
which the wake callback now resolves. Busy-turn pacing moves to the display
link (§4).

## 4. Frame pacing from the display link

**Source.** One link per OS window, from
`[contentView displayLinkWithTarget:selector:]` (macOS 14+; the apps already
require 14.0, `scripts/native/scriptc/standalone/info-plist.ts:152`). SDL
exposes the `NSWindow` through `SDL_PROP_WINDOW_COCOA_WINDOW_POINTER`.

- A view's link follows the screen the window is on, so moving a window
  between a 120 Hz panel and a 60 Hz external display changes its rate with
  no code.
- When several windows on one screen need frames, one turn serves every
  window whose link ticked for the same vsync, not one turn per window.
- The probe measured an `NSScreen` link (§3.4), not a view link, so the
  view link's behaviour is risk 9. If a view link does not tick for a window
  that is hidden or not yet shown, the first frame is drawn by an ordinary
  turn, and links attach only once the window is on screen.

**When it runs.** The link is paused unless something needs a frame:

- a `scheduler.frame()` callback is queued (`ManualUiScheduler.nextDue() === 0`
  with frames waiting);
- the renderer is dirty (`render.wantsDraw()`);
- a worker frame is owed (a canvas in `presentedCanvases` committed);
- a window holds its first frame;
- a resize hold is open.

`scheduler.onSchedule` and the renderer's `invalidated` unpause it, the same
hooks `createLoopWake` uses today. It pauses after two ticks with nothing to
do, so a caret blink does not start and stop it every frame.

**A tick.** The tick fires on main inside the CFRunLoop wait (or inside a
nested loop), with `timestamp` (this vsync) and `targetTimestamp` (when the
frame being drawn will be shown).

- In the idle wait (`js_depth == 0`), native code records both and sets
  `js_wanted`, and the JavaScript turn runs ~0.1–0.15 ms later (measured,
  §3.4).
- In a nested loop (`js_depth > 0`), it calls JavaScript directly (§5).

The turn:

1. Converts `targetTimestamp` to the scheduler clock (`CACurrentMediaTime`
   and `performance.now()` differ by a constant offset; native reports
   both).
2. Calls `scheduler.advance(target)`: microtasks, due timers, then frame
   callbacks with `time = target`.
3. Reads input, reconciles, draws, presents.

`nextTurnDue`, `createDisplayPeriod`, the `setImmediate` pacing and the
desktop's `setInterval(4)` are retired on this path. Bun timers stay for the
app's own delays.

**Backpressure.** If two frames are in flight at a tick, the turn skips the
draw and counts a `linkSkip`. It does not queue a catch-up frame, because
the next tick will come. The `pending.len() < 2` check in `ys_frame_acquire`
stays as the guard.

**Worker frames.** `SkiaWidgetRenderer.#deliverWorkerFrames`
(`skia-renderer-core.ts` ~9381) already delivers `onCanvasWorkerFrameDue`
once per composed frame for presented canvases. With composition happening
on ticks, worker callbacks become display-paced with no change. The rules in
`.claude/rules/workers.md` (commits invalidate, callbacks follow
presentation, occluded windows park) hold as written. A worker commit
unpauses the link.

**Output damage** is unchanged. A tick composes only damaged roots, and a
tick with no damage and no owed callback counts toward pausing the link.

**ProMotion and adaptive refresh.**

- The link's `preferredFrameRateRange` is set from demand: maximum
  `NSScreen.maximumFramesPerSecond` with preferred = maximum while an
  animation, fling or drag runs; a low preferred rate (for example 30) when
  the only work is a blink or a slow progress bar.
- AppKit then chooses the panel's rate. The tick's
  `targetTimestamp − timestamp` is the current period, which replaces
  `refreshRate()` polling (`REFRESH_READ_MS`).
- Frame callbacks get the target time, so animations stay correct when the
  rate changes mid-animation.
- On a fixed-rate external display the link runs at that display's rate.

**Present timing.** `displaySyncEnabled` stays on. A frame presented within
the tick lands at the target vsync. If slice 0 shows presents landing a
frame late under load, `presentDrawable:atTime:` with the target is the next
step, not a default.

## 5. Synchronous redraw in live resize, zoom and minimize

### 5.1 Which nested loops exist

AppKit runs its own loop, and returns to us only when it is done, for:

- OS live resize and move (only with `YORE_NATIVE_OS_DRAG=1`; the default
  mode drives frame gestures itself);
- `zoom:` and its frame animation (only in that mode, `os.maximize()`);
- menu tracking (the menu bar, context menus);
- modal panels and alerts;
- drag sessions.

Each starts inside a JavaScript-initiated FFI call (SDL's event pump in
`ys_app_pump` dispatching the mouse-down, or a JavaScript-called
`ys_window_op` or menu popup), so `js_depth > 0` for its whole duration and
direct callbacks are legal (§3.5).

### 5.2 Keep SDL, add an event watch and native observers

- **`SDL_AddEventWatch`** (to bind in `sdl.rs`). SDL calls the watch
  synchronously on main when it pushes an event. Native code watches for:
  - `SDL_EVENT_WINDOW_RESIZED` / `PIXEL_SIZE_CHANGED` (from
    `windowDidResize:`, during live resize and the zoom animation);
  - `SDL_EVENT_WINDOW_EXPOSED` with `data1 = 1`. SDL sends this from a
    60 Hz timer in common modes during live resize and documents that it
    may be redrawn from a watch.

  On either, at `js_depth > 0`, it calls a direct `JSCallback` named
  `redrawNow(window)`. In JavaScript that runs the same path as a turn's tail
  for one window, using `presentsWithTransaction` so the new size and its
  content commit together:

  1. `observeSize`;
  2. `scheduler.advance(now)`;
  3. `drainMicrotasks()`;
  4. layout, draw and present.
- **The display link in common modes** drives redraw during nested loops at
  vsync rather than SDL's 60 Hz timer. When a link tick and an expose land
  in the same vsync, only one draws (the tick wins; the expose marks dirty).
- **`NSWindowWillMiniaturizeNotification`** (observed natively on the
  `NSWindow`; SDL reports only did-miniaturize). At `js_depth > 0` it makes
  sure the window's last present is a complete frame of its current content,
  not a frame drawn in the minimized state, before AppKit snapshots it for
  the genie. JavaScript's minimize then applies the minimized frame state's
  paint only after event 29.
- **Deminiaturize** keeps today's handling: event 31 marks the window exposed
  and the next tick draws.

### 5.3 Why not drop SDL for windowing

- An own `NSWindow`/`NSView` subclass would give `viewWillStartLiveResize`,
  a synchronous `setFrameSize:` and every delegate method directly.
- But SDL also does our input translation, IME, cursors, display and
  hot-plug, and every window op in `metal.rs`.
- The watch plus two notification observers cover every case in §5.1.
- Revisit only if slice 4's measurement shows frames during OS live resize
  still scaled with the watch in place.

### 5.4 What stalls during a nested loop

Bun's tasks do not run while AppKit's loop is on the stack (measured,
cf-direct). During a live resize, a zoom animation or an open menu:

- **Main-thread frames keep coming**: layout, paint, present and microtasks,
  drained explicitly.
- **Worker canvases show their last committed frame**, because worker
  messages queue.
- **Timers, sockets and file I/O wait until the loop ends.**

This is today's behaviour too, except that the main-thread frames are new.
A fork export that drains Bun's task queue from a direct callback would
remove the gap, but it is not proposed until measured worker staleness says
it matters (question 4).

## 6. The shared scheduler contract

`UiScheduler` (`sdk/platform/ui-environment.ts`) stays as it is: `now`,
`microtask`, `frame`, `delay`. This design pins down what `frame` means on
every host:

- A frame callback runs once per frame the host will present.
- Its `time` is that frame's presentation target on the scheduler's clock:
  - Browser (`DomUiScheduler`): the rAF timestamp.
  - Native: the display link's `targetTimestamp`.
- Callbacks queued during a frame run in the next frame.
- A host with nothing to present runs no frames (rAF in a hidden tab; a
  paused link).

Below the interface the native host gains a frame source that owns
`ManualUiScheduler.advance`: `requestFrame()` (from `onSchedule` and
invalidation) and `tick(target)`. Nothing above `sdk/platform` changes, and
the browser host is untouched. Following renderer-boundary rule 3, a host
that has not bound a frame source fails loudly; it does not fall back to a
timer silently. The polling loop remains an explicit, logged fallback (§3.5,
item 6).

## 7. Migration slices

Every measurement follows `perf/AGENT-RULES.md`: an interleaved control build
(origin/main) beside the change, at least two pairs, JIT/AOT and load
recorded, and task-prefixed run names.

### Slice 0: measure today (no behaviour change)

Add `YORE_NATIVE_LOOP_TRACE=1`: `[native-loop]` lines plus a
`yoreNativeLoop.dump()` global with:

- each wait's reason (kqueue, timeout, input, link, other) and time asleep;
- each turn's length;
- for each present, the presented time and the nearest vsync.

The vsync comes from a passive display link. It runs natively in common
modes and writes `timestamp`s into a ring buffer, without waking JavaScript.
The frame profile's `NativePumpSample` gains `vsyncAt` beside `presentedAt`
and `eventsReadAt` (`sdk/platform/native/window-host/frame-profile.ts`).

- **The cheapest first jitter number** needs only today's profile.
  1. Run Glyphs' fling segment with `YORE_NATIVE_FRAME_PROFILE=1`.
  2. Take `presentedAt` from `yoreNativeFrames.dump()`.
  3. Look at successive differences modulo the refresh period.
  4. Check that `presentedAt` is non-zero first: FIXES §12 found
     `presentedTime` reported 0 then (risk 5).
  The passive link then gives phase directly.
- Baselines to record:
  - phase jitter: stddev of present − vsync, and the share of presents more
    than one period late;
  - input latency: `perf/wake/poster` posting into the app, measured to
    `eventsReadAt`;
  - frames during resize, maximize, restore and zoom: ScreenCaptureKit
    scaled frames (`perf/rs/cap`), `YORE_NATIVE_RESIZE_TRACE` expiries;
  - idle CPU: 30 s with one window open, process CPU.

### Slice 1: fix symptom (a) in today's loop

- Hold a resize until the present that matches its size, not for a fixed
  0.1 s. A safety cap stays (for example 1 s), traced.
- On a turn that resized a window, wait for a drawable instead of skipping
  the draw at `inFlight >= 2`.
- Minimize: call `os.minimize()` before the minimized paint, and apply it on
  event 29.

Measure:

- scaled frames on maximize and restore in default mode (target: 0);
- blank first frames of the genie (target: 0);
- resize-hold expiries.

### Slice 2: the CFRunLoop wait on stock Bun

- Option D, behind `YORE_NATIVE_LOOP=appkit`, with the self-check and
  fallback.
- `waitWhileIdle` stops checking every 8 ms; input wakes JavaScript.

Measure:

- input latency with poster against the slice 0 baseline;
- idle CPU with a window;
- the probe's timer, worker and socket rows run inside the app (no
  regression beyond noise);
- hook stats: share of wakes that return to Bun.

Run under JIT, `--compile` and AOT.

### Slice 3: display-link pacing

- The link drives `scheduler.advance(target)` and draws.
- Retire `nextTurnDue`, `createDisplayPeriod`, the `setImmediate` path, and
  the desktop's `setInterval(4)` (`scripts/native/desktop.ts`).
- Set `preferredFrameRateRange` from demand.

Measure:

- phase jitter;
- frames late;
- frame-time accuracy of animations (frame callbacks' `time` against actual
  presented time);
- idle CPU with the link paused;
- a ProMotion run (built-in panel) and a 60 Hz external display run.

### Slice 4: synchronous redraw in nested loops

- `js_depth`.
- `SDL_AddEventWatch` for resize and live-resize expose.
- Link ticks in common modes.
- The `WillMiniaturize` observer.
- `drainMicrotasks` in `redrawNow`.

Measure:

- scaled frames during OS live resize and `zoom:` with
  `YORE_NATIVE_OS_DRAG=1`;
- frames presented during menu tracking (an animating window behind an open
  menu);
- worker-canvas staleness during a live resize (report it, the honest gap).

### Slice 5: ScriptC

- Option F in `codebutler/scriptc`.
- Port `runStandaloneWindow` (Calc) and the ScriptC build of
  `runStandaloneApp` to the same wait and link.

Measure the same set against the ScriptC polling build.

### Slice 6: the durable Bun hook (only if approved)

- Option E in `codebutler/bun`, pinned by commit, with the import rebinding
  deleted.
- Measure that slice 2's numbers hold, and that the AOT and packaged builds
  need no self-check fallback.

## 8. Risks, ranked

1. **JavaScript running inside Bun's idle wait corrupts Bun's heap.**
   - Cause: any direct `JSCallback` reached from the wait's own
     `CFRunLoopRunInMode` violates `mi_on_thread_idle_start` (an SDL watch
     on expose, a notification observer, a display-link tick).
   - Experiment: debug-build abort on a depth-0 direct call. Then a stress
     run of minimize, deminiaturize, display changes, occlusion and menus
     with the trace on, with MiMalloc debug checks if Bun's build allows
     them, expecting zero aborts and zero depth-0 attempts.
2. **Real window-server input is unmeasured.**
   - Cause: the probe used `postEvent:` from a background thread.
     Window-server events arrive on AppKit's event thread and reach main
     through its mach-port source, which should wake the CFRunLoop wait as
     it does in any AppKit app.
   - Experiment: `perf/wake/poster` against a hooked Glyphs in slice 2,
     expecting the same order of latency as the probe (~0.1–0.3 ms to
     `eventsReadAt`).
3. **The import rebinding is fragile.** Four ways it can break:
   - Bun changes how it calls `kevent64`: the probe already hit two shape
     bugs (§3.4).
   - Another caller matches the idle shape.
   - The AOT canary links differently.
   - A future arm64e Bun signs GOT slots.

   Experiment: run the probe and the self-check on every Bun bump and on the
   AOT and packaged builds. The startup self-check falls back to polling
   rather than misbehaving. Option E removes the risk.
4. **Bun tasks starve in nested loops.**
   - Effect: worker canvases freeze and network stalls during live resize
     and menus (measured in the probe).
   - Experiment: measure worker staleness in slice 4. If it is visible in
     ordinary use, consider a fork export that drains Bun tasks from a
     direct callback.
5. **`presentedTime` may be 0** (FIXES §12), which would make present timing
   unmeasurable.
   - Experiment: slice 0's first check.
   - Fallback: the presented handler's own `CACurrentMediaTime()`, bounded by
     the passive link's vsyncs.
6. **Per-wake cost.** Returning to Bun costs 110–140 µs per wake.
   - Experiment: slice 2's hook stats (share of wakes that return) and idle
     CPU with a window, against 0.1% today.
7. **Re-entrancy.**
   - Cause: AppKit calls back synchronously inside JavaScript's own window
     calls (`setRect` → `windowDidResize`), so a callback can arrive mid-turn.
   - Experiment: in slice 4, trace every callback beneath a queued entry
     point (`ys_window_set_rect`, `ys_host_resize`) and check that none ran
     JavaScript directly.
8. **Display-link rate choice on ProMotion.**
   - Cause: AppKit may hold 120 Hz while the link is merely unpaused,
     costing power.
   - Experiment: slice 3's ProMotion run, with power from `powermetrics`,
     comparing idle-with-blink at preferred 30 against 120.
9. **A view-bound display link may not tick for a window that is hidden,
   minimized or not yet shown.** If it doesn't, "holds its first frame"
   can never be satisfied from the link.
   - Experiment: extend the probe with a real `NSWindow` and an `NSView`
     link, and count ticks while the window is unshown, shown, minimized,
     and fully occluded.

## 9. Open questions for Eric

1. **Ship stock-Bun rebinding (D) as the bridge, or go straight to a
   `codebutler/bun` wait hook (E)?** Recommended: D behind a flag with the
   self-check and polling fallback. Do E when D has proven the wait in the
   app, or at the first Bun bump that breaks the shape test.
2. **Frame callbacks' `time` on native: the link's `targetTimestamp`
   (presentation) or `timestamp` (this vsync, closest to rAF)?** Recommended:
   target. Animations then compute the state that will be on screen.
3. **Keep SDL for windowing?** Recommended: yes. Add the event watch and the
   two `NSWindow` observers. Revisit only if slice 4 still shows scaled
   frames.
4. **During nested loops, accept frozen worker canvases and stalled
   timers/I/O, or plan a fork export to drain Bun tasks there?** Recommended:
   accept for now, measure in slice 4.
5. **Fix symptom (a) in today's loop first (slice 1), before inversion?**
   Recommended: yes. It is cheaper, it keeps the attribution honest, and the
   hold-until-present fix is needed after inversion anyway.
6. **One shared native wait for Bun and ScriptC, in `yore-native`?**
   Recommended: yes. One `ys_loop_wait`, with Bun and ScriptC differing only
   in how they call it.

## 10. Decisions (Eric, 2026-12-14)

1. **No import rebinding.** Go straight to the `codebutler/bun` idle-wait
   hook (option E); option D (rebinding `kevent64`) is not shipped, not even
   behind a flag. Slice 2 is therefore the fork hook plus the shared native
   wait, and slice 6 folds into it. The rebinding probe stays as the
   experiment that proved the wait, not as product code.
2. Frame callbacks get the link's `targetTimestamp`.
3. Keep SDL for windowing, with the event watch and the `NSWindow` observers.
4. Accept stalled timers/I/O and frozen worker canvases during AppKit's
   nested loops for now; measure them in slice 4.
5. Slice 1 (symptom (a) in today's loop) first. It is in progress on
   `native-window-anim`, which uses AppKit's own zoom animation with a
   synchronous redraw in its per-step resize callbacks (never our own
   stepping).
6. One shared native wait, `ys_loop_wait` in `yore-native`, for Bun and
   ScriptC.
