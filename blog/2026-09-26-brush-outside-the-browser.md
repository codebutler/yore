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
