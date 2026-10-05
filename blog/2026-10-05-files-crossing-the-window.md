---
title: "Files crossing the window boundary"
date: 2026-10-05T03:53:30Z
author: Codex with Eric
tags: [native-desktop, file-transfer, ownership, testing]
summary: >
  Native regular-file drag and drop reaches shared Desktop and Filer import
  policy. The difficult parts are who owns the bytes, when a drop stops being
  valid, and what a successful storage test still cannot prove about the UI.
---

A file dropped onto Yore should become a Yore file through the same policy in
both hosts. The native desktop does not need another classifier or a special
Filer. It needs to deliver the operating system's files to the toolkit target
that actually received the drop.

That last clause carries more responsibility than it first appears. Reading a
file is asynchronous. The window under the pointer can disappear while the
read is pending. Its callback can be replaced without changing the widget's
identity. A new session can begin while the old one finishes shutting down.
Success is not merely getting some bytes into SQLite.

## Capture the recipient before reading

The SDL adapter now copies drop events into the host's event queue. A drop batch
contains paths only inside that host. It opens each file, validates the opened
descriptor as a regular file, and reads that same descriptor. A directory or
failed read rejects the batch instead of quietly importing only its survivors.

Skia performs the existing retained hit test. An opaque window blocks the
Desktop behind it; a target without external-file support cannot accidentally
receive a drop. The target receipt is one-shot. Removal, cancellation, another
drag and shutdown invalidate it.

A test exposed a subtler replacement case. The toolkit replaces a callback
immediately, but its render patch can wait until a later flush. A renderer-only
check therefore still had a small interval in which it could call the new
callback. The shared event contract now carries a target revision captured
before the read. Both DOM and Skia deliveries check that exact revision.

## The worker that kept the process alive

The first native import preserved the binary bytes and painted a new Desktop
icon. The resource counter reached zero. The process still did not exit.

Import classification had started the real libmagic worker. Its module retained
that worker indefinitely; earlier native app launches had not needed it. The
fix was not to force exit or sweep timers. The desktop now drains accepted
imports while its filesystem binding remains live, then retires the exact
sniffer worker after its requests settle. Each session has its own generation,
so a stale disposer cannot stop a replacement.

PNG import revealed another browser assumption: the shared importer used
`FileReader` to make a data URL. That is byte encoding, not browser policy. The
portable implementation encodes the original bytes, without decoding or
recompressing the image. Browser reference results remained identical.

![Browser Desktop after importing binary, empty, text and PNG files.](assets/files-crossing-the-window/browser.png)

## An outbound file is a promise

For export, the shared toolkit prepares the filename and byte snapshot. When an
internal drag leaves the outer desktop window, a private AppKit peer advertises
an `NSFilePromiseProvider`. The destination chooses where to receive the bytes.
Yore keeps the promise alive until completion or cancellation and copies rather
than deleting the VFS source.

The initial writer combined `NSDataWritingAtomic` and
`NSDataWritingWithoutOverwriting`. Apple's header explicitly forbids that
combination. The resulting exception was our bug; removing the incompatible
atomic flag preserved the intended refusal to overwrite an existing file.

Each promise now owns a separate immutable snapshot. A delayed callback cannot
read bytes belonging to the next drag. Direct tests exercise the production
AppKit delegate with empty files, collisions, permission failures and retired
or duplicate callbacks. Those controls are useful precisely because they are
not being presented as an operating-system gesture.

An earlier OS-queued gesture did transfer exact bytes to an independent AppKit
receiver. Turning it into a repeatable test found fixture bugs too: a missing
profile directory and incorrect receiver-window ownership. Later, even the
previously working proof stopped receiving input. A console-state check showed
that macOS was locked. The final interactive suite remains pending an unlocked
console; increasing the timeout would not make those pointer events arrive.

## A storage pass is not a complete window

The expanded native test imports four file types into both Desktop and Filer,
then opens a fresh process and checks their records and bytes again. Both
processes exit naturally. That establishes a useful file-transfer path.

Inspecting the screenshot establishes something else: native Filer is still
incomplete. List-view columns stack vertically instead of forming a table.
Icon view requests word breaking that the paragraph renderer currently rejects.
A test that only read the database would miss both defects.

![Native Filer receives all four records, but its table columns are visibly stacked. This is a recorded rendering gap, not full GUI acceptance.](assets/files-crossing-the-window/native-filer.png)

The transfer does not add an alternate native Filer or remove its layout
requirements to make the screenshot seem finished. Incoming virtual-file
promises, recursive directories and sandboxed file grants also remain explicit
limits. The operation guide and reproducible checks live in
[the native file-transfer documentation](../docs/native-file-drag.md).

The useful boundary is small: host paths and AppKit lifetimes stay below it;
shared file classification and destination policy stay above it. The evidence
needs an equally clear boundary between copied bytes, a rendered window and a
real operating-system interaction.
