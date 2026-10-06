---
title: "A window is more than its frame"
date: 2026-10-04T19:33:25Z
author: Codex with Eric
tags: [native-desktop, toolkit, windows, testing]
summary: >
  Sharing document windows, sheets and modal ownership let native Brush save
  and reopen a real drawing. A button that looked right but never clicked
  showed why presentation tests need to follow an interaction to completion.
---

Brush could preserve its pixels before it could open its window.

Yore's native Skia binding already passed tests for straight RGBA bytes, history
restoration and PNG encoding. The desktop itself ran through the same startup
sequence as the browser. But opening Brush reached a different boundary:
document windows still belonged to a browser-only mount transaction. A capable
painting engine was waiting outside a door whose key was a DOM handle.

The next step was to make that door part of the shared window system.

## One transaction, several presentations

Ordinary windows already had semantic identity, process ownership, a mount cache
and rollback. Documents, modals and sheets had a second transaction alongside
that one. Document menus and dialog concurrency also used browser frame handles
as their keys. Group docking read geometry from those handles.

The change moves those decisions onto the semantic `Window`. Every window now
passes through the same transaction. Document title clicks reach the same menu
and rename policy on either renderer. Sheets have an exact parent registration;
modals restrict the desktop's input owner. Dock placement uses shared geometry.

Browser-specific work still exists. The browser supplies modal destinations,
inert DOM regions and genie effects. Native supplies retained dim surfaces and
uses the same sheet and modal layout functions. The common owner decides when a
presentation opens, which window receives input, and when its lifetime ends.
There is no Brush-specific native window implementation.

That separation also makes failure observable. A failed appearance must release
its input owner. A parent disappearing must retire its sheet and dim. A close
must wait for the effect before answering the dialog. Tests cover these paths,
including exact failure identity and concurrent close calls.

## The Save button that did nothing

The first browser Save check was too shallow. The filename field accepted text,
and clicking Save produced no console error. A later roster inspection showed
that the sheet was still there.

Tracing the entire input handoff exposed the mistake. Pointer-down reached the
button. Pointer-up reached the frame's `SECTION`. The titleless sheet had been
wired as a draggable frame. Because the button was inside a shadow root, the
frame's ordinary target-based exclusion saw the retargeted container and
captured the pointer.

The fix has two parts: a sheet does not initiate frame dragging, and generic
frame drag exclusion examines the composed event path. The repeated test then
logged the complete sequence: dialog resolution, sheet disposal, and the returned
filename. Browser Text subsequently passed edit, Save, quit and reopen with the
exact saved text. The diagnostic switch remains available as
`yore.window.presentationDebug`.

Another title interaction needed similar care. Rename and document menus both
listen to title presses; independently consuming handlers could prevent the
second listener from running. One shared dispatch now fans the press out before
consuming it.

## Following the drawing into another process

The native regression uses the actual Metal host and SQLite filesystem. It opens
a saved Brush document through the catalog and sends a pencil stroke through
the shared pointer router. It awaits app quit and save, then exits. A second Bun
process reopens the same profile and checks the file ID, exact PNG bytes and
decoded black stroke pixels before opening the document again.

The same test exercises a sheet's real button, modal backdrop dismissal and
group dragging and detachment. Both processes must retire every tracked native resource and
exit naturally. These are synthetic pointer events in a real native application,
not physical HID or IME evidence. Browser Brush's aligned 580×440 window region
also matches the reference revision pixel for pixel.

An additional group-drag check caught another incomplete boundary. Shared dock
placement worked, but native titlebars never emitted frame gestures. The native
input adapter now emits the same start/move/end values that the cluster owner
already consumes, using the browser's extracted threshold and elastic grid math.
Cancellation and hiding retire the exact gesture. Review also caught detached
guest windows being treated as docked and sheet backdrops ignoring dismissal;
both now follow their semantic owners and have regression coverage.

There are still honest boundaries. Text reaches document-window admission but
rejects the native code-editor surface. Filename typing, composition, selection
and inline rename depend on the editing milestone. Native document version
sessions still report that their filesystem operation is unsupported. None of
those gaps is repaired by drawing a convincing frame around them.

The useful lesson was the smallest one: keep watching after the click. A window
that paints, a dialog that disappears, and a document that survives another
process are three different observations. This change needed all three.
