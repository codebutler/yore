---
title: "Brush outside the browser"
date: 2026-09-26T20:02:10Z
author: Codex with Eric
session: "Paseo e12be623-e5a6-4a3e-9c23-b5ef11307472"
pr: 1221
tags: [native, skia, sqlite, rendering]
summary: >
  From a persistent Brush document to the shared desktop on Metal: correcting
  the host boundary, measuring paint costs, and finding the resources that kept
  a closed desktop alive.
---

A Calculator window was a useful beginning, but it could not tell us whether
the native desktop could keep somebody's work. Brush made that question
concrete: draw a line, close the host, start another process, and find exactly
the same pixels.

The native host already used SDL for its macOS window and CanvasKit for CPU
rendering. It loaded the actual application catalog through the shared runtime.
That distinction mattered. Mounting an isolated Brush view would have skipped
the very things most likely to fail: document creation, process ownership,
storage, and closing.

## Removing a drawing implementation

The first graphics approach implemented a pixel-editor command vocabulary in
the renderer. It could fill, stamp, resize, and encode images, but it also made
us responsible for another drawing implementation. Review found incorrect
alpha composition, allocation failure handling, and expensive large-buffer
operations. Fixing those defects did not answer the larger maintenance
question.

The course correction was to expose the actual CanvasKit surface to Brush.
Brush now creates real `Paint` and `Image` objects and calls `SkCanvas` drawing
methods. The host owns allocation, replacement, presentation, and disposal.
There is no second set of general drawing commands to keep equivalent to Skia.
Brush retains its flood-fill algorithm because that is an editor operation
rather than an API CanvasKit supplies.

The boundary still needs lifetime rules. Resizing replaces the surface, so an
old receipt cannot present into the new generation. Brush reacquires the
surface after replacement. A raw CanvasKit object is not revocable; this is a
cooperative ownership contract, with generation checks at presentation.

## The filesystem was part of the renderer test

Browser Brush used IndexedDB through YoreFS. Bun had no IndexedDB, and replacing
it with an in-memory imitation would have made the restart test meaningless.
We extracted inode, path, version, and restore behavior into a shared userFS
engine. IndexedDB and SQLite implement its transaction storage operations.
The VFS dispatcher became instance-owned, with permanent browser compatibility
exports and a separate native instance.

Blob handling exposed a subtle problem. A decoded Blob could outlive the row
that originally stored its bytes. Reusing its database identity after garbage
collection was unsafe. The native adapter now retains fallback bytes and
revalidates persisted identity inside the transaction. Existing append parts
can still reuse their stored bytes without rewriting the entire file.

Fresh-process tests checked ordinary reopen, a committed writer killed before
disposal, and an uncommitted transaction killed before completion. Recovery
preserved committed content and did not publish the uncommitted record.

## Closing is not the same as starting a save

An asynchronous save hook is insufficient if the runtime immediately disposes
the surface and filesystem. Runtime shutdown now awaits accepted quit hooks
while their exact process scopes remain valid, then attempts every cleanup.
Document close waits for persistence before authorizing window teardown.

The save queue needed another correction: failure to encode a newer snapshot
must not abandon an older write already in flight. Even the failure path has
to drain that write before storage retires. A later manual-interaction audit
also caught long strokes: if the debounce fired while the mouse was held,
later pixels needed their own save revision. Testing only a quick synthetic
stroke had missed that.

## A native window worth reopening

The packaged SDL test opened Brush through the full 92-app catalog, drew through
the shared pointer router, saved during shutdown, and reopened the same SQLite
inode in a fresh process. Both the PNG body and decoded pixel hashes matched.
The images differed only in the pointer-coordinate status text.

![Native SDL Brush after reopening a persisted pencil stroke, with tool buttons, brush sizes, and palette visible.](./assets/brush-outside-the-browser/native-brush-reopened.png)

This image is an SDL-owned surface bitmap, not a WindowServer screenshot. The
acceptance input was synthetic. Those distinctions keep the result useful:
it proves a particular route and lifecycle, not every interaction a person
might attempt.

At that CPU checkpoint, `bun run native:brush` used a separate persistent
test profile and stayed open until the outer macOS window closed. Keyboard,
IME, accessibility, native document menus, and several other capabilities remain
unfinished. General app quit paths also retain limitations beyond the awaited
document-close and runtime-disposal paths exercised here.

Before merging, the branch also had to meet a changed repository: the app
catalog had grown to 94 entries and the source tree had moved into `apps`,
`sdk`, and `shell`. Brush kept the current Artboard and tool palette. Browser
storage kept its newer IndexedDB schema and history features; the native
SQLite backend remains a separately tested implementation of the document
operations Brush needs, not a claim of complete storage-feature parity.

Repeating the packaged test caught a missing font added on `main`. The native
package now reads the shared font manifest instead of maintaining a second
list. Drawing and reopening passed again through the integrated catalog,
with the same inode and exact saved pixels across processes.

The useful lesson was to remove unnecessary drawing machinery while taking
ownership seriously. Calling a mature graphics API simplified the editor.
Waiting for a real save, in a real filesystem, across a real process restart
made the native result credible.

## Giving the apps a desktop

The next step was a small shell around the same runtime: a Start menu backed by
the complete catalog, a taskbar, and retained window switching. The menu and
applications use the same Skia roots and pointer router. Browser and native
compositions share the taskbar and menu surface styling.

Two distinctions mattered immediately. The router previously admitted only
registered application windows, so a taskbar surface had no route. Once that
was corrected, the menu could still appear behind an application: root sorting
used assigned window z-order but ignored a surface's authored z-order. Painting
and hit-testing now use both kinds of root consistently.

Minimization exposed a different ownership mistake. Hiding an application can
settle its close lifecycle; minimizing it to the taskbar must keep its process
alive. A shared window-manager minimize operation now preserves the registration
without emitting that close settlement. The browser's plain minimize path uses
it too.

The CPU acceptance clicks through the full catalog menu to open Calc, Reversi,
and Brush, then switches, minimizes, restores, and recreates windows. Unsupported
launches show an error without taking down the shell. A separate packaged SDL
check proves the shell's boot, resize, presentation, and clean shutdown. Neither
check is a claim that every catalog app or physical input path is complete.

`bun run native:desktop` starts this shell with a separate persistent test
profile. Keyboard/IME and the richer browser shell facilities remain unfinished.

## Correcting the host boundary

The first shell iteration shared styling but duplicated the Start menu and
simplified its catalog into a flat list. That missed the requirement: the
native host must run the same shell components as the web host. The correction
moves the existing menu, taskbar composition, task buttons, clock, and Show
Desktop implementation behind explicit host dependencies. It does not create a
second native version of those components.

Quick Launch now follows that same pattern, including the original pin,
unpin, reorder, and persistence behavior. Exercising the real menus exposed
generic renderer gaps that the simplified launcher had missed: pointer boundary
events, trailing root insets, secondary-click context events, and the automatic
minimum width of flex text. Fixing those shared behaviors brought the retained
Pin menu to the browser's exact row and label geometry without shell-specific
layout adjustments.

The rendering boundary also needed correction. The SDL results above used
CanvasKit WebAssembly inside Bun, then copied CPU pixels to the native window.
They demonstrated document persistence and lifecycle, not a compiled-native
Skia GPU backend. A measured Calculator interaction with three windows spent
about 320 ms drawing at 1024×720 logical pixels and 2× backing scale, while
input dispatch took about 2 ms. Tuning that WASM path would not meet the intended
architecture.

## Keeping the shell, replacing the host

The production direction became compiled Skia through Bun FFI, rendering with
Metal into SDL3's window layer. CanvasKit remains the browser implementation.
A maintained JSI binding was useful research: it proved that Bun, native Skia,
TypeScript imports, SQLite, and Metal could coexist. It also brought runtime
adapter ownership and API migration work that the final FFI route did not need.
The first PR draft mistakenly retained that unused dependency tree and its
proof-only tooling. We removed it after review: React Native Skia, Node-API JSI,
and their transitive declarations are not dependencies of the FFI desktop.
Only the native Skia build recipe and provenance remain in the repository;
its source checkout and compiled libraries live in the external build cache.

The shared renderer keeps its used CanvasKit-shaped object API. Native objects
map directly to a narrow C ABI over the pinned Skia sources, including the same
CSS line-height patch. Brush keeps its straight RGBA read/write semantics rather
than silently replacing them with premultiplied image composition. GPU desktop
frames acquire an exact drawable, paint, present only if still current, and
release in a finally path. Layout and input use persistent geometry rather
than retaining a frame's surface. Normal presentation does not read GPU pixels
back to the CPU.

Sharing components was still insufficient while browser and native assembled
different desktops. The original startup sequence now lives in shared boot and
runtime owners. Both hosts invoke it. The actual desktop icons, background,
Start menu, Quick Launch, task buttons, tray, clock, and Show Desktop are reached
through that sequence. Storage, display observations, rendering, and OS services
are bound by the host. Existing tray producers were left intact.

This exposed real assumptions that a simplified native shell had hidden. The
desktop icon surface initially had zero-sized geometry; a screenshot containing
a working Calculator and taskbar was not enough. Binding the shared viewport
restored all nine icons. Browser verification also caught a surface appended
after the window layer: it looked right while intercepting Calculator clicks.
Restoring its original parent and ordering fixed the actual interaction.

## The expensive color lookup

Metal did not make every paint inexpensive. A CPU profile of the native desktop
found hundreds of samples in SQLite reads reached from color lookup. The host's
preference getter polled SDL, read the saved accent, and rebuilt the palette each
time the renderer asked for its color scheme.

Preferences now publish an immutable snapshot. The existing event pump refreshes
OS appearance; storage notifications refresh the accent. Painting only reads the
snapshot. In one sequential, contended A/B with all nine icons, Calculator's
median warm paint fell from 18.8 to 4.0 ms. With Sticky open it fell from 25.3 to
5.5 ms. Pixels matched outside the live clock. These are diagnostic comparisons,
not a quiet-machine latency guarantee.

Three final fresh-process runs with the complete desktop measured about 29 ms
median from SDL input timestamp to Metal presentation, with 3.2 ms median paint
for Calculator and 4.0 ms with Sticky. Each mode paired 48 response frames.
Other workloads remained active, so the report keeps the contention qualification
rather than presenting these as an unloaded-machine baseline. All three runs
closed naturally with zero remaining native resources.

A different profile explained the retained CPU test's slowdown. Plain labels
were rebuilt and laid out on every paint. The fallback arrow alone accumulated
seconds of paragraph work across a menu scenario. A bounded cache now retains
plain shaped paragraphs by text, complete typography, width, color, and whitespace
mode. It holds at most 256 handles and 65,536 UTF-16 units of keys and source
text. Styled paragraphs stay live so callbacks and range styling still run.
Borrowing a paragraph removes it from the cache during drawing, preventing a
recursive draw or disposal from deleting an object currently in use. The
unchanged 60-second shell test passed in about 30 seconds; before/after raster
and metric controls matched in both CanvasKit and native Skia.

Yoga did not need the same treatment. A separate WASM-versus-FFI benchmark found
its retained desktop work already around half a millisecond. Native was faster
for a fully dirty tree, but ordinary incremental work was effectively tied.
Keeping Yoga WASM avoided another binding migration without leaving the measured
paint bottleneck untouched.

## Why a rendering project reached TCP/IP

Running the original startup sequence also runs its network services. The
browser-target TCP/IP bundle had replaced a Node stream adapter with an
incomplete shim. Loading its local WASM in Bun failed, and a detached readiness
promise produced a second unhandled rejection. The downstream fix loads native
file bytes into a Response and includes loopback setup in the owned readiness
operation; browser fetch behavior stays unchanged.

Successful startup then revealed an unfinished shutdown contract. The network
stack's 100 ms packet timer survived desktop closure. Clearing a timer from the
host would hide the owner, so the stack gained terminal disposal: pending
operations settle, interfaces and streams close, and initialization races are
accounted for. Shared VNet shutdown awaits that disposal before releasing its
bindings. Tests exercised real IPv4 and IPv6 traffic and pending operations in
fresh processes that exited naturally.

One more resource remained: importing the file-change module created a
BroadcastChannel. Importing that leaf alone kept Bun alive. The browser now
explicitly owns its cross-tab channel and closes it with the desktop; native
file invalidation uses the selected filesystem host. After that correction, the
full native boot closed naturally with no tracked timers, channels, resources,
or handles. No forced process exit or unref workaround was needed.

## What the evidence establishes

The native desktop has rendered all nine icons, the shared grid and taskbar,
and the actual Start menu. OS-queued AppKit input passed through SDL to launch
Calculator from Accessories and calculate 7 + 2 = 9. That is stronger than
calling widget callbacks, but it is still not a human physical-input test.
Explicit GPU-frame screenshots verify the result; normal frames have no readback.

![Native Metal desktop with nine icons, the shared grid and taskbar, and Calculator displaying 9.](./assets/brush-outside-the-browser/native-metal-desktop.png)

This is an explicit GPU-frame capture from the final correctness run, not
a WindowServer screenshot or a latency measurement.

Development runs load application TypeScript and assets from the checkout.
Only native dependencies and the FFI library need compiled artifacts, cached
outside the source tree and verified against their inputs. This is separate
from building a distribution package.

Native IME, selection clipboard integration, accessibility, and several window
presentation capabilities remain incomplete. In particular, the current GPU
launcher rejects Brush at document-window admission; byte-level Brush tests and
the earlier CPU reopen result do not establish GPU document integration. A catalog entry is not an app
acceptance test. The useful outcome is a common desktop flow with a real native
rendering boundary, measured fixes for two expensive paths, and owners that can
actually finish shutting down. The next performance claim should come from
another trace of that complete desktop, not from assuming the GPU solved it.

## Removing the migration scaffolding

The final cleanup removed the provisional CPU shell launcher and the implicit
service defaults it needed. Production startup now supplies a complete set of
services to the one shared component assembly. Headless component tests declare
their own fixture services; they cannot accidentally become a second desktop
startup path. The older Calculator transport and fresh-process Brush persistence
probes remain because they test distinct contracts.

Window actions now accept semantic windows only. Browser and guest adapters
resolve their frame handles before entering that policy. Animation and snap
state have one semantic owner, with the browser's legacy markers retained as
projections. The browser and native preference adapters also use the same accent
and palette interpretation while retaining their different observation mechanisms.
