# Private macOS host feasibility seam

This directory is a Milestone 1 feasibility probe, not a public GUI API. The
Objective-C++ addon owns every AppKit/CoreVideo/CoreGraphics identity. Its Bun
caller receives only copied event values and invokes a fixed set of operations:
`status`, `poll`, `resize`, `requestClose`, `acceptClose`, `presentBgra`, and
idempotent `dispose`. The feasibility-only `captureViewPng`,
`probeNativeCapabilities`, and native-synthetic tracking operations are private
test surfaces. The bitmap is cached by the owned `NativePixelView`; it is
visual evidence for the view's `drawRect` path, not a WindowServer screenshot.
There is no native handle lookup and no generic command route.

`poll()` temporarily pumps at most 64 AppKit events and checks a 2 ms budget
between event dispatches. A single `[NSApp sendEvent:]` can enter an AppKit
tracking loop, so 2 ms is not a hard call-duration cap. The live physical
drag/resize starvation gate remains unresolved; the native-synthetic probe is
run in a child process with an external watchdog and is not physical-input
evidence.

The 2026-09-19 watched native-synthetic `NSEvent`/`NSApp postEvent` run reached
and returned from `performWindowDragWithEvent:`, but changed no window geometry,
emitted no resize, and produced no armed viewport value. It therefore does not
show that AppKit accepted a tracking session. Its 500 ms hold produced a 17.31
ms maximum armed `poll()` and a 21.68 ms maximum armed heartbeat gap, but those
numbers are inconclusive without observed tracking geometry. Startup timing is
reported separately. A 5.5 s parent-process watchdog bounded the child.
Physical live drag/resize remains a required gate. If it reproduces starvation,
the plan's private helper-process value transport must replace the in-process
pump; a reentrant JavaScript callback inside AppKit tracking is not an
acceptable fix.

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
JavaScript.

Each `napi_env` owns an independent reference-counted lifecycle registry. The
N-API wrap finalizer owns `HostState` deletion; the environment cleanup hook
retires AppKit/display resources but never deletes a still-wrapped state. An
off-main finalizer publishes its record for a later main-thread drain without
dispatching to the main queue. A temporary environment reference covers the
entire finalizer callback, so a concurrent drain may delete the published host
record without freeing registry state beneath that callback. The diagnostic
ordering trace is capped at 256 records and reports discarded history. Evidence
writes serialize snapshot and file replacement. The fresh-process probe
verified both orders on this workspace: forced GC completed `finalizer-main:1`
before cleanup, while an outstanding host recorded `cleanup-dispose:1` before
`finalizer-main:1`. Cleanup ran on the main thread in both cases. A worker
environment rejected window creation with `ERR_NATIVE_HOST_THREAD`; its cleanup
did not close the main environment's visible window.

`presentBgra` validates all row/dimension arithmetic and synchronously copies
the typed-array bytes before returning. The caller may therefore release or
reacquire a CanvasKit/WASM heap view immediately after the call.

`NativePixelView` privately conforms to all required `NSTextInputClient`
methods. The structural probe verified that AppKit accepted it as first
responder, provided an input context, and published an `AXButton` child with the
expected parent, role, and label. This is responder/protocol and semantic-tree
publication evidence only. It is not real composition, candidate-window,
marked-range, VoiceOver navigation, or physical keyboard proof.

The temporary `.app` packager copies the exact resolved Bun executable, addon,
runner, build record, launcher, and `Info.plist` beneath `/private/tmp`. Its
unique staging directory is renamed into a named `.app`; replacement is allowed
only when the existing directory contains the exact probe ownership marker.
The launcher resolves resources relative to itself. The watched direct
execution of that launcher used only a system `PATH`, a bundle working
directory, and the bundled Bun 1.4.2; it loaded the copied addon, opened and
closed a real AppKit window, ran the structural
capability probe, and disposed twice. Runtime and addon hashes matched their
sources, and every `otool -L` dependency was positively classified as a system
library/framework (bundle-relative dependencies would also have to resolve to
a file inside the bundle). Two consecutive package-and-launch runs passed.
This is an unsigned local feasibility bundle—not a LaunchServices/Finder launch,
clean-machine release, signing, notarization, updater, or retained-data
validation.

Build and probe with the installed toolchain only:

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-host.mjs
/opt/homebrew/bin/bun scripts/native/probe-macos-host.mjs
/opt/homebrew/bin/bun scripts/native/probe-appkit-tracking.mjs --hold-ms 500
/opt/homebrew/bin/bun scripts/native/probe-host-lifecycle.mjs
/opt/homebrew/bin/bun scripts/native/package-native-probe-app.mjs
```

These commands write generated artifacts and evidence beneath
`/private/tmp/yore-native-host`; they do not change repository dependencies.
The current evidence files are `appkit-tracking.json`, `lifecycle.json`, and
`native-bundle.json`. The addon build record captures the full compiler command,
SDK, Bun/N-API versions, source hash, and output hash.
