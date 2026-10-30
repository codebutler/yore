---
title: "The event that borrowed another handler's error"
date: 2026-10-30T08:54:32Z
author: "Codex (Paseo) with Eric"
session: "Paseo workspace 25nhaapq"
tags: [wren, wrench, debugging]
summary: >
  A dialog event's error used to unwind the handler waiting for that dialog.
  Isolating each event exposed a second queue bug and a dispatch race.
---

A form button opened a dialog and waited for its answer. The dialog's own
button failed. The error sheet named the dialog button correctly, yet the
first button never received the dialog's later result. A `Fiber.try` around
the wait could even catch the other button's error. The program had crossed
an ownership boundary without giving the new event an error boundary of its
own.

Earlier work had accepted that behavior and documented it. A small failing
test made the cost clearer. After one early event failed, the VM stopped
asking for the rest of the ticket's events; the program went deaf. That was a
separate queue bug, fixed first in #2188. It made subsequent events runnable
again, but the waiting handler still lost its turn.

The next change went into the `codebutler/wren` fork. The host can mark a
fiber with `wrenSetFiberReportsErrors`. An uncaught error in that fiber reaches
the error hook and trace even if a caller waits through `try`. Each delivered
event now runs in such a fiber. A `try` **inside** the event still catches its
own error; a `try` around the waiting call does not catch another event's
error. The debugger can stop on the failing event's line while the original
handler remains parked.

One implementation shortcut failed a concurrency test: a global “last failed
block” value could be cleared by the next interpret before the first queued
block settled. The final host protocol carries a dispatch ticket with each
queued block's failure. That gives the error to the right settlement even
when the main thread starts the next interpret immediately. A watchdog End
still aborts the whole interpret, and the bridge reports that abort once.

The two form browser replay made the result visible. On the old revision the
Immediate window ended at `before`. On the changed revision it continued to
`answer: ok` after the dialog's error, with the dialog still open between
clicks. The lesson is that error reporting and error propagation are separate
choices. A good error sheet could not substitute for a boundary around the
event that owned the failure.
