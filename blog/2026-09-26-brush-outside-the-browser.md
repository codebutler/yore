---
title: "Brush outside the browser"
date: 2026-09-26T20:02:10Z
author: Codex with Eric
session: "Paseo e12be623-e5a6-4a3e-9c23-b5ef11307472"
tags: [native, canvaskit, sqlite, rendering]
summary: >
  Getting Brush into a native window required less drawing API and more honest
  ownership: real CanvasKit surfaces, durable storage, and shutdown that waits
  for the last stroke.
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

The manual launcher is now `bun run native:brush`. It uses a separate persistent
test profile and stays open until the outer macOS window closes. Keyboard,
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

The native target is compiled Skia rendering through Metal directly into SDL3's
window layer. CanvasKit remains the browser backend. The native binding and
GPU surface lifetime need production integration. A clean native build of
the existing Skia revision, including our text patch, has now drawn directly
into SDL3's Metal layer. A combined scratch host then ran the maintained Skia
bindings inside Bun, drew four GPU frames, and presented them without CPU
readback. TypeScript imports, SQLite, and queued callbacks still worked. This
establishes the combined host path, but it is not yet the shared desktop
renderer; text parity, production lifecycle handling, and real application
input latency remain to be verified.

Development loading is separate from distribution packaging. The launcher now
reads TypeScript and assets from the checkout and caches compiled native helper
artifacts by their build inputs. Restarting picks up source edits without
bundling the catalog or copying its assets. Packaging remains available for
standalone distribution and its existing regression probes.

The browser now enters the same desktop-session assembly as the native host,
including the original tray view and existing global tray registry. A real Mail
producer exercised icon updates, window toggling, process keepalive, and cleanup;
there is no separate native tray model or migrated set of app producers. Runtime
binding remains available through awaited app shutdown and is released afterward.
Browser comparisons showed only the previously accepted font fallback changes.
Desktop icons, wallpaper, workspaces, and native audio still need their own shared
host integration.

The native dependency foundation is now reproducible from pinned sources. It
builds Skia and the maintained bindings into an external cache, retains licenses
and replayable patches, and supplies the same maintained public API types for
the browser. Six CPU text raster comparisons matched exactly across the two
bindings, including variable font weights. Graphics controls still expose small
gradient differences and a backing-format decision for Brush. Those results are
recorded separately; neither the dependency build nor CPU parity establishes a
working production GPU desktop or improved application latency.
