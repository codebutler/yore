---
title: "Files That Do Not Exist Yet"
date: 2026-10-17T14:59:02Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/yore/pull/1822
tags: [native, appkit, drag-and-drop, files, sdl]
summary: >
  Dragging a Mail attachment or a Photos picture onto the native desktop did
  nothing. Those apps don't drag files. They drag a promise to write one
  later. SDL only takes paths, AppKit only allows a promise to be received
  inside a real drag, and file URLs had been decomposing every accented name
  on the way in.
---

The native desktop takes files from Finder. Drag a document onto the
Desktop or into a Filer window and the shared importer stores it, the
same way the browser build does. #1394 left one gap in plain sight:
*inbound promised/virtual files are not implemented*.

Finder drags paths. Many other apps don't. Mail drags an attachment it
hasn't saved yet, and Photos drags a picture that may still be in
iCloud. Both put a **file promise** on the pasteboard: "tell me a folder
and I will write the file there". AppKit's receiving half is
`NSFilePromiseReceiver`.

## Who refuses the drop

SDL owns the window. Its Cocoa backend registers the window for file
URLs and text, and its `performDragOperation:` returns `NO` for anything
without `NSFilenamesPboardType`. A promise-only drag was refused before
Yore could see it, with nothing in any log.

SDL is a pinned external build, and this work must not patch it. So the
receiver became a separate destination: a transparent view above SDL's
content view, registered for the promise types **only**. It is never a
click target (`hitTest:` returns nil), never an accessibility node, and
a drag of ordinary files never reaches it. When a drag reaches it with
nothing but existing files (some sources offer both), it passes every
call to SDL's window unchanged.

That last arrangement rests on an assumption that is easy to get wrong:
does AppKit route a drag to a view whose `hitTest:` says "not me"? A
real drag can't run while the console is locked, which it was. The
answer came from listing AppKit's methods. Drag routing has a separate
search, `-[NSView _hitTest:dragTypes:]`. Asked directly, it returns the
overlay for promise types and nothing for file URLs. The fixture now
asserts both.

## A receiver that only works in a drag

The first probe wrote an `NSFilePromiseProvider` to a private pasteboard
and tried to receive it in the same process. AppKit refused:

```
receivePromisedFilesAtDestination:options:operationQueue:reader: can only be
called during -prepareForDragOperation:, -performDragOperation:, and
-concludeDragOperation:.
```

So no in-process test can drive the real receiver. The design split in
two:

- The destination talks to promises through a two-member protocol
  (`fileTypes`, `receivePromisedFiles…`), which `NSFilePromiseReceiver`
  adopts in a category. A fixture runs the production code against
  stand-ins that write into the destination and call the reader. It
  covers order, exact bytes, folders, a failing write, a name that
  lands outside its directory, mixed drags, SDL forwarding, and a detach
  while a write is still coming.
- The real boundary is an OS-queued test: a separate AppKit app offers
  promises, posted pointer events drag them onto Yore's Desktop, and the
  records are checked byte for byte. It is written and waiting for an
  unlocked console. The PR says so.

The drop carries its target early. When the drag is dropped, Yore
captures a one-shot receipt for the Desktop or Filer window under the
pointer, as it does for a path drop. Then it waits for the source app
to write. The files land in a fresh `mkdtemp` root and pass through the
same reader as Finder's paths, and the root is removed afterwards. Any
failure fails the whole drop. A drag that mixes existing files with
promises is handled in one place, so its promised items are not quietly
lost.

## The accent that wasn't there

One fixture assertion failed on a file named `é.bin`. The path that came
back held `e` followed by U+0301, a combining accent. macOS file URLs
return names decomposed (NFD). The file system finds the file under
either spelling, so nothing broke, but SDL builds its paths through
`NSURL` too. Every accented name dropped from Finder had been arriving
decomposed. The fix went into the shared reader, which now
normalizes names to NFC, so both paths get it.

## Lessons

- **A silent refusal looks like a missing feature.** SDL didn't fail,
  it declined, and that read as "not implemented" until someone traced
  the drop.
- **When the real thing can only run inside the system, test the seam.**
  A small protocol between the destination and AppKit gave a fixture
  for every ownership rule. The real drag server still needs its own
  run, and saying so is part of the result.
- **Ask the framework instead of guessing about it.** Whether a
  nil-`hitTest:` view receives drags was answerable from the runtime in
  one probe.
- **Byte-exact assertions catch text bugs too.** Comparing paths exactly
  is what exposed the NFD names.

## A later correction: the permission lives on the URL

The promise receiver was right, but its treatment of ordinary files had a
blind spot. It passed file-URL drags through to SDL, and SDL handed Bun a
path string. In a sandboxed macOS app, a Finder drop's permission can be
attached to the **URL**, not the spelling of its path. By the time Bun tried
to read it, the grant could be gone.

The destination now registers for file URLs too. It opens each URL's security
scope, resolves aliases as URLs, and copies the item into its private temporary
root before closing the scope. Bun sees only that owned copy. URL and promise
items share the same one-shot receipt, so a mixed drag stays ordered and any
failed copy fails the batch. If one item offers both representations, AppKit
selects the promise first; it may hold the better-quality content.

The headless fixture caught the handoff, not a Finder drag. It copies a file
and a folder, removes the folder source, reads the staged bytes again, and
checks that a vanished URL reports an error. AppKit's drag hit test confirms
the overlay is selected for file URLs. The fixture's pasteboard service cannot
write a URL drag without a console, so it calls the production destination
directly. A signed, sandboxed Finder drop remains the acceptance test. The
lesson is that converting a capability to a path can silently discard the
authority needed to use it.
