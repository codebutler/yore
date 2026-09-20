# Private macOS host feasibility seam

This directory is a Milestone 1 feasibility probe, not a public GUI API. The
Objective-C++ addon owns every AppKit/CoreVideo/CoreGraphics identity. Its Bun
caller receives only immutable event values and invokes a fixed set of
operations: `poll`, `resize`, `requestClose`, `acceptClose`, `presentBgra`, and
idempotent `dispose`. The feasibility-only `captureViewPng` operation returns a
copied bitmap cached by the owned `NativePixelView`; it is visual evidence for
the view's `drawRect` path, not a WindowServer screenshot. There is no native
handle lookup and no generic command route.

`poll()` temporarily pumps at most 64 AppKit events and at most 2 ms per call.
Viewport, focus, consecutive pointer-motion, and display-frame values are
coalesced; discrete pointer/key input is capped at 256 records without
reordering across motion/down/up barriers. Overflow emits `input-loss`, which
requires the semantic input owner to cancel capture rather than leave a press
stuck. The Bun runner's 8 ms poll
timer is evidence that Bun tasks can coexist with the bounded AppKit pump. It
is explicitly not the production scheduler design. Likewise, the Calculator
runner advances `ManualUiScheduler` from bounded monotonic deltas and paints
pending invalidations on native frame-due values only for this feasibility
gate; it is not the final desktop scheduling service.

The display-link thread only writes atomics. Every callback resolves its
context through a private mutex-protected registry and holds that mutex while
using it. The lookup key is a monotonic, addon-private lifetime correlation
passed as callback userdata—not the reusable `CVDisplayLinkRef` address.
Disposal marks the context stopping, calls `CVDisplayLinkStop`, then erases the
correlation under the same mutex before release. This drains an in-flight
access and makes even a late callback for an old link a no-op without an ABA
match to a new link. Safety does not depend on the installed CoreVideo header's
undocumented stop/join behavior. The
header promises only “Stop timer for DisplayLink.” No native path calls
JavaScript. Explicit `dispose` is the required lifecycle path. An already
disposed finalizer only deletes inert state. An unexpected live finalizer on a
non-main thread transfers ownership to an asynchronous main-queue cleanup
instead of risking a GC/shutdown deadlock; that fallback is not accepted as a
shutdown guarantee until the separate GC/process-cleanup probe exists.

`presentBgra` validates all row/dimension arithmetic and synchronously copies
the typed-array bytes before returning. The caller may therefore release or
reacquire a CanvasKit/WASM heap view immediately after the call.

Build and probe with the installed toolchain only:

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-host.mjs
/opt/homebrew/bin/bun scripts/native/probe-macos-host.mjs
```

Both commands write generated artifacts and evidence beneath
`/private/tmp/yore-native-host`; they do not change repository dependencies.
