---
title: "A window's owner is not its caller"
date: 2026-11-05T14:55:05Z
author: Codex with Eric
session: paseo://agent/1d4e286a-510e-4d2e-b66b-2f3c39804fbc
tags: [wren, toolkit, lifecycle, debugging]
summary: >
  Moving made-app wallpapers onto the generated desktop service exposed two
  different meanings of ownership—and an error sheet hiding behind its own dialog.
---

The wallpaper looked right. Its command ran once. Its secondary window stayed
open when the wallpaper closed. Then a button in a dialog failed, and the error
message appeared behind the dialog that had caused it.

That was the useful screenshot of this change. A runtime refactor can preserve
its successful path while quietly moving an error into the wrong window.

## Moving the desktop layer

Wrench's made wallpapers and screensavers had a private route into the desktop.
The emitted Wren posted `wrench.desktop`, and the runtime built a wrapper for the
form's children, mounted it, and supplied a key callback. The service already
knew how to place desktop content; the runtime still knew how that content
should behave.

The new route is the generated face of `sdk/system/wallpaper.ts`.
`Wallpaper.mountDesktopLayer` accepts a widget, including a Window whose content
is to appear without its frame, and returns a `DesktopLayer`. The program keeps
that handle and calls its show, hide and dispose methods. The service owns the
keyboard policy too: wallpaper commands run on the bare desktop, opted-in form
handlers can hear keys while another window is active, and text-entry keys stay
in their text field. Screensavers install no key route.

This also made ownership harder to ignore. A Window remains detached while its
children live in a desktop layer. Checking only the Window's mounted flag would
allow a second layer to claim it. The service now records that claim explicitly,
refuses a second mount, and restores the original children if mounting or key
registration fails. Reopening uses a fresh form instance.

## Two answers to “whose window?”

Suppose Main shows Detail. Main is the caller, but Detail needs its own lifetime.
Closing Main should not destroy a nonmodal Detail. If Main asks Detail to appear
as a dialog, however, Main is still the parent it should sheet onto.

The toolkit now lets an embedder establish a Window's lifetime once, before its
first presentation. Wrench does that when it adopts each Form. Showing the Form
later cannot replace that lifetime with whichever caller happens to show it.
Ordinary code-built windows still use their caller's lifetime.

It was tempting to remove the old form-entry wrapper immediately. Its lifetime
job had moved into an explicit toolkit contract. Focused lifetime tests passed.
The browser comparison found its other job.

## The failure after the callback

In the reference and branch browsers, Main opened Detail with `showDialog`.
Detail's button deliberately aborted on line 5. Both runs reported the correct
handler and source line. In the branch without the entry wrapper, the error
sheet nevertheless attached to Main, underneath Detail's modal surface.

The callback had already unwound when the runtime asked where to show the error.
The surrounding form-entry scope still mattered at that point. Restoring it put
the sheet back on Detail, matching the reference:

![A deliberate line-5 error displayed as a sheet above the Form2 dialog.](./assets/window-lifetime-and-caller/dialog-error.png)

That scope stays in this change. Removing it is separate work, with both error
parenting and source attribution as requirements. An earlier owned-callback
prototype hit another version of the same problem: catching an error in a helper
fiber and rethrowing it preserved catchability but lost the original traceback.
Reporting every caught error would not fix that contract.

## Rendering was not enough

Review then pushed on the public API rather than just the made-app path.
Disposing a layer removed its children but left the original Form loaded.
Showing that detached Form could put up an empty frame. The fix gives the
external presentation an explicit claim on the Window; teardown disposes that
Window too, following its existing forced-Unload behavior. Failed construction
releases the claim and restores the children.

Testing direct disposal through the real Wren host found my next mistake. The
mount lived inside a multiline `Fn` without an explicit `return`. It painted,
but the form stored null instead of the returned layer handle. A hide followed
immediately by a raise looked fine because the layer had never hidden. The new
runtime tests check visibility *between* those operations and exercise the
actual generated handle. They also caught a forced-close path that had not
marked Wren's default form copy closed, preventing a fresh copy on reopen.

The lesson is specific: establish lifetime ownership explicitly, but audit every
other use of the context before deleting it. Test what remains after a callback
returns or fails. And compare the error UI as carefully as the successful render;
a correct log line does not guarantee that the user can see the message.


The follow-up found a way to remove that remaining context stack without
intercepting exceptions. The Wren fork now lets an embedder associate an opaque
value with a closure and read the nearest association from the actual call
stack. An owned callback can call the user's function directly. A user's
`Fiber.try` still catches the same object; an uncaught error still points at the
original handler. Returning, yielding, recursion and error unwinding use the
VM's existing rules.

That made the boundary smaller, but testing the details mattered again. Review
caught a class-name check that accepted a user-defined class named `Fn`. The
fork setter now checks the internal value kind and reports failure without
writing into the object. Another regression appeared only in the IDE: normal
error reports carried the captured owner, but the debugger's earlier stop still
chose its parent from the outer callback. Debugger stops now carry the same
native context, before any evaluation or unwinding can change it.

The useful test was a custom UserControl event on Main raised by Detail. Its
handler must finish before Detail continues, its dialog belongs to Main, and
a timer it creates dies with Main while Detail remains open. The same failing
handler must remain catchable and report Main's original line if uncaught.
Those checks now run through real mounted windows as well as both sandbox VM
threads. The remaining binding pulse and failure messages stayed: they are IDE
instrumentation, not an alternative route into the toolkit.

## Two ways to stop a callback

A follow-up runner test appeared to lose the third invocation of the same
callback on the worker VM. The page sent its reply. The worker resumed Wren,
decoded the callback, and posted its next host call. Then the page stopped
receiving messages.

The first cause was in the observation itself. On Bun 1.4.2, awaiting
`expect(pending).rejects.toThrow(...)` stalled delivery from a real Worker.
A two-message worker reproduced it without Wren or repository imports. Awaiting
the rejection first and then asserting on the resulting error let the original
nested sequence pass five consecutive times on both VM threads. No transport
workaround belonged in production for that failure.

Waiting for the preceding callback to finish exposed a second, real defect.
The dispatcher remembered just one host call that had answered early and was
waiting for Wren to ask for its result again. A nested call overwrote that
record; completing the nested call cleared it. The outer call still existed,
but a new event arriving before its `RESUME` was queued as a fresh interpret.
That interpret could not start until the suspended one finished.

The fix preserves the enclosing resume gaps as a stack. Completing a nested
wait removes that ticket, leaving the outer gap available for the next event.
Ending the interpret clears all its gaps before requeueing undelivered callbacks
in their original fire order. Six regressions failed before the change and
passed afterward, covering rejection, outer-first completion, stale tickets,
cleanup ordering, and real callbacks on both threads.

The two failures looked alike from the test's timeout. Tracing both sides of
the message boundary separated a test-runner stall from a lost continuation.
