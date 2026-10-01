# macOS helper host — phase 1

Status: **partial M1 feasibility evidence**, not a desktop host completion claim.

The selected direction is an AppKit bundle-main helper that supervises an exact
bundled Bun child. AppKit stays on the helper process main thread; phase-1 IPC
runs on a helper worker thread; Bun polls an AppKit-free Node-API addon. This
structurally isolates Bun from a future AppKit live resize/drag tracking loop.
The checkpointed in-process host remains comparison evidence only.

The same private helper/addon binaries now also contain a separately selected
protocol-v2 **pattern mode**. That mode proves helper-owned `MAP_SHARED` pixel
pools, addon copy/publication, two-generation retirement, and process cleanup.
It still creates no AppKit window or view and is not the phase-2 presentation
or Calculator milestone.

Phase 1 intentionally has no `NSWindow`, pixels, renderer integration, input,
IME, clipboard, drag/drop, or accessibility schema. Existing editing and
accessibility contracts remain requirements; they are not replaced by a generic
message bus or frozen prematurely here.

## Closed phase-1 contract

The stream header is 40 bytes serialized field-by-field in little-endian order,
never a packed C++ struct:

| Offset | Bytes | Value |
| ---: | ---: | --- |
| 0 | 4 | magic `YORE` |
| 4 | 2 | version `1` |
| 6 | 2 | finite message kind |
| 8 | 2 | header size `40` |
| 10 | 2 | zero flags |
| 12 | 4 | payload length |
| 16 | 8 | nonzero session |
| 24 | 8 | nonzero generation |
| 32 | 8 | increasing sequence |

The only kinds are `Hello`, `HelloAck`, `Heartbeat`, `ShutdownRequest`,
`ShutdownAck`, and `ProtocolError`, each with one exact fixed payload size. The
maximum payload is 256 bytes. Read buffering is capped at 16 KiB; writes are
capped at 64 frames and 16 KiB; each flush makes at most 128 syscalls. The
helper requests `POLLOUT` only while bytes are queued and bounds interrupted
poll retries.

Descriptor 3 is an inherited implementation detail, never returned to JS. The
addon accepts one process-wide claim only, on the Bun main thread, after checking
the private launch marker and a connected local stream socket. It duplicates
the endpoint with `F_DUPFD_CLOEXEC`, closes descriptor 3, and registers a
per-`napi_env` cleanup hook. Repeated opens and worker contention are rejected
before touching any possibly reused descriptor. `Hello` also binds the helper
PID to `getppid()` and the child PID to `getpid()`. Heartbeats cannot precede
`HelloAck`, and `HelloAck` cannot repeat.

Malformed, stale, truncated, or out-of-order input poisons and closes the
transport. Reads and decoding are interleaved under fixed budgets. Only a
drained read-side EOF establishes inbound completion: write-side `EPIPE`, child
exit, or a valid `ShutdownAck` cannot hide buffered or trailing invalid bytes.
After read EOF the helper stops polling the HUP socket and performs bounded
child reap/termination waits.

## Reproduction and evidence

Run on the recorded Apple-silicon macOS toolchain:

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-helper-phase1.mjs
/opt/homebrew/bin/bun scripts/native/package-macos-helper-phase1.mjs
/opt/homebrew/bin/bun scripts/native/probe-macos-helper-phase1.mjs
```

Outputs are under `/private/tmp/yore-native-helper-phase1`:

- `build.json`: exact compiler commands, source/output SHA-256 values,
  toolchain, dependencies, and protocol-test result.
- `package.json`: bundled Bun/helper/addon hash equality and positive dynamic
  dependency classification.
- `phase1-probe.json`: fresh-process lifecycle and watchdog evidence.

The 2026-09-20 verified run recorded 199 native assertions. They cover exact
bytes/endian, malformed and stale correlation, fragmentation, read/write caps,
bounded final bursts with malformed tails, ack-plus-EOF draining, truncated EOF,
quiet input-only polling, low-numbered descriptor collisions, and exec
close-on-exec behavior while the exec child remains alive.

The direct bundled-main integration run verified:

- 50 Bun heartbeats followed by acknowledged shutdown, read EOF, environment
  cleanup, exit 0, and no remaining helper/child;
- helper-process CPU ratio `0.0151` and supervisor rate `112.6/s` over 1199 ms;
- explicit EOF while Bun deliberately stayed alive another 510 ms, with no HUP
  spin (`0.0167` CPU ratio, `99.1/s` supervisor rate);
- a real low-descriptor launch (stdin closed) completing normally;
- post-handshake child `SIGKILL` classified as child crash, reaped with status 9;
- post-handshake helper `SIGKILL` observed by Bun as parent EOF; Bun wrote
  evidence, disposed, exited, and did not remain orphaned;
- repeated-open descriptor 3 was reused by `/dev/null` and remained intact,
  worker open was rejected, actual `FD_CLOEXEC` was set, and pre-ack/repeated-ack
  ordering checks were rejected.

Every scenario has one external 10-second lifetime, with an 8.5-second stage
budget that reserves cleanup time. READY, direct-child queries, evidence reads
and polling, process exit, pipe EOF, orphan checks, and cleanup are all bounded
by that lifetime. Helper ownership is always anchored to the spawned process
handle. A reported helper PID must equal that handle's PID, and a reported child
PID is accepted only after `/usr/bin/pgrep -P` observes it as the helper's direct
child. Cleanup never signals unvalidated wire-reported PIDs; before READY it can
only signal the process handle and children independently discovered beneath it.

Cleanup completion is observed rather than inferred from signal delivery. The
harness records the helper exit code, waits until every validated/discovered
child PID is gone, requires natural stdout/stderr EOF, and records elapsed
cleanup and child-death time. Reader cancellation is lifetime-bounded but does
not turn missing natural EOF into success. Any cleanup-stage error leaves the
scenario registered with `cleanup-failed` evidence instead of releasing
ownership.

Two focused fault classes also passed. Eight malformed READY iterations per run
correctly identified the spawned helper but reported an unrelated sentinel as
its child: direct-child validation rejected each one, measured cleanup removed
the actual fixture helper/child, natural pipe EOF occurred, and the sentinel
remained alive. Five complete runs exercised 40 such cleanup races without an
error. A second scenario completed
process exit and pipe EOF, then injected an acceptance failure: the scenario was
still registered as owned, measured cleanup ran, and the sentinel again remained
alive. The package is an unsigned local feasibility bundle launched by its main
executable; LaunchServices/Finder, signing, notarization, update, and
clean-machine release gates remain open.

## Boundary still open

The earlier native-synthetic `performWindowDragWithEvent:` call returned
immediately and is not a live drag/resize proxy. No physical input or live
tracking gate has passed. The AppKit surface/presentation slice still requires
separate review, and later locality design must keep native IME/accessibility
in the AppKit process without moving desktop activation, modality, or other
semantic policy below the existing platform layer.

## Phase-2 pattern integration (partial slice 2)

Run:

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-helper-phase2-pattern.mjs
/opt/homebrew/bin/bun scripts/native/package-macos-helper-phase2-pattern.mjs
/opt/homebrew/bin/bun scripts/native/probe-macos-helper-phase2-pattern.mjs
```

Protocol v2 has a compile-time rule table only: the six reviewed
launch/heartbeat/shutdown values plus `SurfaceOffer`, `SurfaceAccept`,
`SurfaceReject`, `FrameCommit`, `FrameRelease`, `RetireRequest`, `RetireReady`,
`SurfaceRetire`, and `SurfaceReleased`. There is no runtime registration or
generic command route. JavaScript receives copied metadata and checksum/status
values only; file descriptors, mapping addresses, and native objects remain in
the addon.

The helper creates three mode-0600 regular backing objects per generation,
marks each original descriptor close-on-exec, and unlinks each name directly
after `mkstemp`, before sizing or mapping with checked layout arithmetic. The
unavoidable interval between creation and unlink is not claimed crash-proof;
the watchdog measures named-file deltas. The helper transfers only
close-on-exec duplicates.
The addon validates and adopts all three descriptors as one operation, maps
them `MAP_SHARED`, and closes the descriptors after mapping; the helper closes
its originals after `SurfaceAccept`. Both sides cap all current, pending, and
retiring records at two generations/96 MiB. Unmap precedes `SurfaceReleased`;
the helper keeps its pool until that acknowledgement.

`commitBgraFrame(generation, sequence, pixels, width, height, rowBytes)` is the
single private producer operation. It accepts only an attached, nonempty
`Uint8Array` backed by an ordinary `ArrayBuffer`; shared, detached, wrongly
sized, fractional-layout, and non-opaque inputs are rejected before a commit.
The result object is allocated before the slot lease. From validated pointer
acquisition through the synchronous copy there are no further N-API calls.
Publication transactionally queues the commit; a full queue returns the slot
to free state so the caller can retry the identical bytes and sequence. A
response construction failure after accepted publication poisons the session
to prevent an ambiguous duplicate retry.

The deterministic pattern generator is now only a JavaScript test adapter over
that operation. It uses nonzero byte-offset views, defines row padding, and
proves empty, shared, detached, wrong-type, wrong-length, and fractional inputs
leave no pending commit. The helper acquire-validates every publication and the
pattern fixture independently recomputes the FNV-1a checksum. The three-slot
fixture fills every slot, observes immediate backpressure, processes releases,
and proves the exact retained bytes and sequence are accepted on retry. Every
accepted frame receives exactly one release.

The verified run records 60 mapping unit assertions under ASan/UBSan and 20
repeats, while preserving the 199 v1 protocol and 254 transport-core
assertions. Three normal subprocess runs plus explicit-dispose terminal hold,
child `SIGKILL`, and helper `SIGKILL` scenarios run under a 10-second external
watchdog. Each normal run verified eight checksummed frames, two backpressure
retries, eight releases, two generations, zero checksum mismatches, and zero
final mappings. Crash cases left no owned process and created no additional
named backing file relative to the pre-probe snapshot. Three named files from
the deliberately failed pre-fix watchdog run remain preserved in `/private/tmp`
under the no-deletion instruction; new pools unlink their names immediately
after `mkstemp`, so the verified helper-crash run added none. Private injected
N-API failure cases also prove that result allocation fails before a slot lease,
while any response-property failure after accepted publication poisons and
closes the transport so JavaScript cannot retry ambiguously.
Evidence is written under `/private/tmp/yore-native-helper-phase2-pattern/` as
`build.json`, `package.json`, and `probe.json`.

The transport/mapping checkpoint itself is presentation-neutral. A subsequent
uncommitted AppKit comparison slice has separate native-view evidence; it is
preserved while the SDL candidate below is evaluated and is not retired by the
SDL gate.

## SDL 3.4.16 window-surface gate (partial)

The candidate SDL path reuses the same helper process, Bun child, private
socket, mappings, codecs, generation state, and watchdog. It adds no second
supervisor and no public GUI or native-handle API. `phase2-presentation.*` is
the finite private cross-thread seam shared with the preserved AppKit
comparison; `phase2-sdl-surface.*` and `helper-sdl-main.cc` are the candidate
window adapter and bundle main.

Reproduce from the exact upstream source tarball (the build script performs no
network access and refuses a pre-existing output directory):

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-sdl3.mjs \
  --source-tar /path/to/SDL3-3.4.16.tar.gz \
  --output /private/tmp/a-fresh-sdl-build
/opt/homebrew/bin/bun scripts/native/build-macos-helper-phase2-sdl.mjs \
  --sdl-build /private/tmp/a-fresh-sdl-build
/opt/homebrew/bin/bun scripts/native/package-macos-helper-phase2-sdl.mjs \
  --bundle /private/tmp/yore-native-helper-phase2-sdl/a-fresh-name.app
YORE_NATIVE_PATTERN_BACKEND=sdl \
YORE_NATIVE_PATTERN_OUTPUT=/private/tmp/yore-native-helper-phase2-sdl \
YORE_NATIVE_PATTERN_HELPER=/private/tmp/yore-native-helper-phase2-sdl/a-fresh-name.app/Contents/MacOS/YoreSDLHost \
  /opt/homebrew/bin/bun scripts/native/probe-macos-helper-phase2-pattern.mjs
```

The source input is SDL 3.4.16 with SHA-256
`7322236cd12090c3eb40b9728be4d49c76f66ad17d04369584d4ecad5cf77c68`.
It is built for arm64 macOS 14 with shared-library output, tests/examples/static
library/libusb disabled, and an `@rpath` install name. The bundle gate requires
the helper to resolve SDL only through
`@executable_path/../Frameworks`; SDL may resolve only `/usr/lib` and Apple
system frameworks. The installed Homebrew SDL is not copied. This remains a
scratch feasibility input, not a committed vendor update.

For each frame the adapter validates the shared layout and opaque alpha, wraps
the bytes as top-down `BGRA32`, honors SDL locking, and converts into a
separate adapter-owned surface using the source and destination pitches. Only
after all shared-memory reads and unlocks finish does `FramePrepared` authorize
the supervisor's exactly-once release. Installation reacquires the
resize-invalidated window surface, locks as required, performs a checked
format conversion, ends both lock scopes, and only then calls
`SDL_UpdateWindowSurface` on the SDL main thread. Every helper startup also
creates an RLE-accelerated test surface, proves `SDL_MUSTLOCK` is true, converts
while the surface reports `SDL_SURFACE_LOCKED`, and proves it is unlocked on
return. This covers the lock-required branch that the ordinary Cocoa window
surface does not exercise.

The shared mapping state retains its independent 96 MiB cap. SDL presentation
has a separate 128 MiB cap covering exact adapter-owned BGRA buffers, 64-byte
row-pitch padding, a 64 KiB accounting reserve per retained SDL surface, and a
64 KiB reserve for the transient shared-memory wrapper before any pixel-buffer
allocation. Current plus pending copies and preparation staging all participate
in admission. The gate-14 normal runs measured a 3,268,608-byte peak and zero
adapter-owned bytes after teardown. Together the shared-mapping and
adapter-admission ceilings account for at most 224 MiB. SDL's window-surface
allocation, Cocoa and compositor backing, SDL allocator metadata beyond the
explicit reserve, and
process/library memory are OS/library-owned and outside those ceilings;
they must be measured separately for production budgeting.

This gate requires every submitted BGRA pixel to be opaque. A future CanvasKit
hookup must composite the desktop background before submission rather than
silently treating this pattern-only constraint as general alpha support.

An injected failure occurs after the destination copy but before the update is
accepted. It is terminal: the safe owned copy remains alive until teardown,
the shared slot is still released exactly once after the completed read, and no
installed-frame acknowledgement is emitted. The destination may already have
changed, so this gate makes no old-pixel or last-frame-preservation claim.

The accepted gate-14 bundle and run under
`/private/tmp/yore-native-helper-phase2-sdl/` record
three normal runs with eight checksummed/presented/released frames, two mapped
generations, two retirements, zero provider references, and zero final
mappings. The observed scale was 2.0 before and after programmatic resize; that
is observed backing state, not forced metadata. The 800x480 SDL window-surface
bitmap was inspected for orientation and channel order; its converted PNG is
`normal-0-sdl-window-surface-gate14.png` with SHA-256
`e226003d5c4de04fda218f3650ac816d712679f14d61991d31976f78c7988f27`.
This is SDL-owned surface memory, not a window-server screenshot. The largest
measured `SDL_UpdateWindowSurface` call in those three runs was about 6.8 ms,
but this is an observation only, not a hard callback-duration bound.

The same watchdog passes result-allocation fault, ambiguous-response poison,
explicit-dispose terminal hold, child crash, immediate helper crash, and the
post-copy update-failure scenario. The immediate helper-crash test exposed and
now covers two terminal-ordering cases: write-side peer closure cannot dispose
the reader before read EOF, and EOF supersedes surface values decoded earlier
in the same poll so JavaScript cannot operate on already-unmapped state.

`SDL_EVENT_QUIT` and the selected window's close request now request bounded
supervisor shutdown without immediately stopping either bridge queue. The SDL
main callback continues draining prepare/install/clear ownership work; it joins
the supervisor only after completion. If shutdown does not complete during the
3.5-second main-thread drain used by the final SDL quit callback, the helper
exits with status 70 rather than freeing state still referenced by the thread.
Watchdog cases inject an SDL window-close while preparation is pending and an
SDL quit while installation is pending. In the final gate-14 run they completed
in 186 ms and 246 ms, respectively, cleared adapter ownership to zero, reaped
both processes, and left the backing-file inventory unchanged. These are
native-synthetic lifecycle tests, not physical close or live-interaction
evidence.

## Production Calculator BGRA hookup (bounded)

The same bundle and supervisor now have a finite `--phase2-calc` composition;
there is no second transport or app-specific branch below the composition
entry. `RunBgraSurfaceSession` owns the protocol, helper pools, generation
state, presentation queue, resize, retirement, capture, and shutdown.
`RunPatternSupervisor` only supplies deterministic fixture settings. The Calc
child imports and calls the unchanged `mountCalc`, `SkiaWidgetRenderer`,
`UiEnvironment`, and font-role contracts, while the pattern child remains a
regression adapter over the same `commitBgraFrame` operation.

The Calc child uses a revisioned dirty latch separate from its immutable
pending snapshot. A render consumes the revision visible at render start;
invalidations during flush, draw, or a backpressured retry remain newer.
Accepting the pending snapshot clears only that snapshot. The deterministic
`test-calc-frame-queue.mjs` regression rejects A, invalidates B, verifies the
same A bytes and sequence are retried, then observes exactly one B render and
submission. It also verifies that resize discards an unaccepted old-generation
snapshot and coalesces the outstanding invalidations into one new-generation
render.

The package script bundles the TypeScript dependency graph for Bun and copies
the exact reviewed CanvasKit 0.42.0 WASM, its manifest, the three required
`ui`/`mono`/`display` font faces, SDL 3.4.16, the addon, and the installed Bun
runtime. The bundle child resolves these only relative to its own Resources
directory. CanvasKit uses a CPU `BGRA_8888/Premul/SRGB` raster-direct surface.
Before every draw the child composites an opaque desktop background; it then
reacquires the WASM typed view and snapshots it for retry-safe submission.

Resize allocation is ordered before `SurfaceAccept` and admitted against a
32 MiB old-plus-new CanvasKit cap. The old frame and helper presentation remain
usable until the new generation is accepted. Only then does the helper request
old-generation retirement. A pre-accept allocation failure can reject and
unmap the offered generation while leaving the old generation current. Any
unaccepted snapshot for a generation is discarded, not retried, once that
generation begins retirement. The monotonic generation high-water remains in
force after rejection.

Reproduce after building and packaging to a fresh `.app` leaf:

```sh
YORE_NATIVE_CALC_BUNDLE=/private/tmp/yore-native-helper-phase2-sdl/a-fresh-name.app \
  /opt/homebrew/bin/bun scripts/native/probe-macos-helper-phase2-calc.mjs
```

The accepted local run records three dirty-driven renders: the initial surface,
one resize-backed replacement, and one fixture invalidation after live idle. It
verifies the unchanged tree's 19 buttons, display `0`, all three font roles,
three checksummed shared publications, three SDL presentations/releases, two
retirements, zero final mappings, and complete environment/CanvasKit disposal.
The native backing scale is observed as 2.0; the final SDL surface is 768x1088
after a 384x544 logical resize. Peak helper mapping memory is 13,221,888 bytes,
peak CanvasKit allocation is 4,366,336 bytes, and peak retry snapshot memory is
3,342,336 bytes.

Scheduler advancement and heartbeat use actual monotonic elapsed time and are
independent of dirty rendering decisions. After the first generation-2 frame
is installed, the helper keeps that accepted generation presentable and sends a
private fixture-idle-begin value. For at least 250 ms there is no capture,
retirement, shutdown request, render throttle, or disabled child render path.
The helper requires zero commit and presentation growth, while the child
requires a live CanvasKit surface, clean dirty latch, no pending snapshot or
offer, and zero render/submission growth. The helper then sends one private
fixture invalidation; the child routes it through the ordinary invalidation and
dirty-render path, and shutdown proceeds only after exactly one additional
frame is presented. This is programmatic fixture activity, not input evidence.
Startup heartbeat gap and subsequent maximum heartbeat gap are recorded
separately. CPU, heartbeat, and copy timings are evidence, not production
latency claims or hard callback bounds.

The separate allocation-failure run injected failure while allocating
generation 2, before `SurfaceAccept`. The child rejected that offer, never
activated the failed resize generation, and retired generation 1 exactly once
at shutdown. SDL invalidates window-surface contents on resize, so the helper
explicitly repainted its safe owned generation-1 copy into the resized surface;
the captured 768x1088 bitmap had opaque expected desktop pixels at both sampled
corners instead of the prior transparent backing. The run ended with zero
CanvasKit, snapshot, adapter, or new mapping ownership. This proves bounded
rollback for this injected allocation failure, not arbitrary renderer recovery.

The captured SDL window-surface bitmap at
`/private/tmp/yore-native-helper-phase2-sdl/calc-native-surface.bmp` was
inspected after PNG conversion: orientation and channels are correct and the
complete title, display, four-column keypad, 19 controls, and wide zero key are
visible. This is SDL-owned surface memory, not a window-server screenshot.
`probe-calc.json`, `probe-calc-allocation-failure.json`, and their child evidence
contain the bounded subprocess, resource-hash, memory, scheduler, heartbeat,
resize, rollback, lifecycle, and cleanup records.

This remains partial M1 evidence and the native harness is not the normal
catalog/bootstrap C1 gate. It does not prove physical live drag, physical
input, real IME composition, VoiceOver, or production performance. SDL's Cocoa
responder already owns text-input behavior; a future
`NSTextInputClient`/`NSAccessibility` adapter must first prove how it attaches
without competing responders. No such integration is assumed trivial here.
