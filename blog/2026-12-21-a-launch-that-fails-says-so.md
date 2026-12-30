---
title: "A launch that fails says so"
date: 2026-12-21T03:28:13Z
author: "Claude with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (agent ad1386b67c4570c45)"
pr: https://github.com/codebutler/yore/pull/2886
tags: [apps, launch, errors, workers, dialogs]
summary: >
  Choosing an app from the Start menu used to do nothing at all when the app
  failed to start: the launcher dropped the rejected promise. Now every
  launcher reports a failed launch through one path in the app runtime. You
  get one alert, written for a person, in the DOM and Skia renderers alike.
---

When you pick Glyphs from the Start menu and Glyphs throws during `create()`,
you get no window, no error and no sound. The menu closes and the desktop
looks the same as it did before. #2870 found where the error went. The Start
menu passes the launch promise to the environment's `AsyncRetirement`, which
holds it so teardown can wait for it and then discards the outcome. The
rejection is collected, never shown.

![Before: Start ▸ Accessories ▸ Glyphs with an app that throws. The desktop is unchanged.](assets/2026-12-21-a-launch-that-fails-says-so/before.png)

## Fixing it in one place, not in every launcher

The first job was a census of the places that launch an app and ignore the
result: the Start menu, desktop icons, the taskbar's pinned apps, Filer's Open
and Open With, Run, `dispatchUrl` for a `glyphs:` link, startup items, and the
`loadAppModule` handoffs between apps. Wrapping each one in its own
try/catch-and-alert would give us nine copies, and the next launcher would be
the tenth that forgot.

Nearly all of them go through the same three runtime calls: `openApp`,
`toggleAppVisibility` and `startApp`. Each already has a catch block that rolls
the launch back and rethrows. That is where the report goes now. The runtime
gained an event beside the existing `appDied`:

```ts
launchFailed?(app: Readonly<{ id: string; label: string }>, error: unknown): void;
```

Both hosts (`shell/platforms/yoreos.ts` for the browser, the native desktop and
iOS, and the macOS standalone runtime) connect it to one reporter. The reporter
shows an alert through the existing Dialog service, worded like #2842's
messages: "Glyphs couldn't open." and then the error's message. It also logs
the whole error with `[apps] Glyphs (glyphs) couldn't open:`. The runtime
doesn't know about dialogs, and the dialog doesn't know about launchers.

A few launchers skip `openApp` and call `loadAppModule` directly, because they
need the module's own methods: Open With needs `openFile`, URLs need `openUrl`,
and file actions call whatever the action names. Those three use the same
reporter around their load, as do the two other handoffs behind a click: a
taskbar pin (on desktop and the new mobile grid) and a file dropped on a
droplet. `dispatchUrl` was also calling `mod.show()`
without awaiting it, so a failing show rejected into nothing even after the
fix. It now goes through `openApp`.

## Showing it exactly once

A launch failure can reach the reporter more than once. The runtime reports
it, then rethrows it to Open With, which used to show its own "couldn't open
the file" alert. The macOS standalone runtime has a notification for a failed
open request too. Three rules keep this to a single alert:

- **Mark the error.** The reporter puts each error it shows into a `WeakSet`,
  and `launchFailureReported(error)` lets any later handler step aside. Open
  With and the standalone open-request path both check it.
- **A cancel is not a failure.** If the user cancels a disc install, the
  launch rejects with `CANCELLED`. A broken alias rejects with `EBROKENALIAS`,
  and the desktop already shows its own toast for that. An `AbortError`, a
  stale launch that a newer one replaced, and a launch interrupted by a runtime
  that is shutting down all stay silent too.
- **A dead runtime says nothing.** Once the runtime is disposed it raises no
  more `launchFailed` events.

## The worker made the message unreadable

Glyphs runs as a worker app, and the first browser run showed the alert with
the worker's whole stack trace pasted in as the "reason". When `create()`
failed in the worker, the init path posted `String(error.stack)` across the
worker boundary as the error message. So the main thread had only a stack to
build its Error from.

Looking at it uncovered a second problem. The RPC reply kept an error `code`
only when the error was a `YoreError`, but `CancelError` isn't one. A user
cancelling a disc install inside a worker app would therefore reach main as a
plain failure, and the new reporter would show an alert for a cancel. Worker
replies now send the error in parts: `errorCode` for any string `code`,
`errorName` when it isn't plain `Error`, and `errorStack` separately. Main
rebuilds an error with the right message, name and code, and keeps the worker
stack for the log. Two fixtures cover it. One worker app throws in `create()`
and has to arrive as exactly `"fixture create failed"`. The other rejects its
`show()` with a `CancelError` and has to arrive as `CANCELLED`, with no alert.

![After, DOM renderer: "Glyphs couldn't open." with the error message, in a Can't Open alert.](assets/2026-12-21-a-launch-that-fails-says-so/after-dom.png)

![After, Skia renderer: the same alert, drawn by CanvasKit.](assets/2026-12-21-a-launch-that-fails-says-so/after-skia.png)

## A self-inflicted scare

Near the end, a worker-client test failed every time: a stall-detection test
expected `["not-responding", "responding"]` and got nothing. To find out
whether the protocol change caused it, I swapped the three origin/main files
into the worktree with a loop over `$F`. That shell was zsh, and zsh doesn't
word-split an unquoted variable. The backup `cp` copied nothing, and the
following `git show HEAD:… >` wrote over my uncommitted edits. The edits were
recovered from the session transcript and applied again. The test failed
the same way with the protocol change taken out, after passing on the same
code earlier, while the host's load average sat near 190. So it is a timing
test on a saturated machine, not this change. The real lesson is to
commit work in progress before any experiment that writes over files, however
short the experiment.

## What's left

- The native Metal desktop wasn't checked on screen. The Skia cache it needs
  had been deleted, and rebuilding it was on hold. The macOS standalone and
  native hosts are connected to the same reporter, and the runtime tests
  exercise it without a renderer.
- A broken alias opened from the Start menu or Filer is still silent. Only the
  desktop shows its toast. Aliases are a different failure with their own
  wording.
- Wren's `Apps.open` and the terminal's `open` show their own errors as well
  as the new alert, since the program asked and the user should see it. The
  `scripting.ts` adapters, mail previews and the installer still call
  `loadAppModule` directly and hand the error back to their caller.
- When a macOS standalone app's own first launch fails, the alert is raised,
  but the session then ends and the process exits, so it is probably never
  seen. Keeping the process up for the alert is a follow-up.

## Lessons

- **Report at the point every path shares, not in each caller.** The rollback
  catch in `openApp` was already the one place every launch goes through, and
  it needed one line.
- **Mark the error, not the call site.** Using the error's identity in a
  `WeakSet` lets any number of handlers agree that a failure has already been
  shown, without passing flags between them.
- **Errors that cross a worker boundary lose their meaning unless you send
  the parts.** A message string can't tell a cancel from a crash. Send the code
  and name too.
- **In zsh, quote it or use an array.** Better still, commit before you
  experiment.
