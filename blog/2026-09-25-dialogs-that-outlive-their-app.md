---
title: "The dialog that outlived its app"
date: 2026-09-25T09:55:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
tags: [registry, lifecycle, dialogs, wrench, abort-signal]
summary: >
  Kill Wrench while its New Project dialog is up and the app is gone but the
  dialog stays, floating over everything that opens later. Every dialog mounted
  as an ownerless "dialog" window, so the registry never knew it existed. The
  fix gives each process a lifetime signal and lets a dialog be withdrawn with
  its owner, without answering, because an answer would bring the dead app back.
---

Wrench opens with a New Project dialog: pick a template, a sample, or a recent
project. Kill Wrench from the Monitor while that dialog is up, and Wrench
disappears from the process list. The dialog does not. It sits centered over
the desktop, modal backdrop and all, above every window you open afterwards.

![The New Project dialog still on screen after killApp("wrench"): no Wrench window, no taskbar button, just the orphaned modal.](assets/dialogs-that-outlive-their-app/before-kill.png)

## Why the registry couldn't see it

Yore's app registry owns everything a running app holds: windows, tray icons,
timers, custom teardowns. `killApp` and `quitApp` walk that record and sweep it.
A window gets onto the record when `mountWindow` registers it, and it registers
only windows whose `app` is a real entry in `APPS`.

Every dialog in the system mounts with `app: "dialog"`. There is no such app.
That gate exists on purpose: system windows like the network dial-up modal must
not be treated as app processes. It also means no dialog is ever recorded
against the app that opened it.

For a sheet this doesn't matter. A sheet is attached to a parent window, and
when the parent is removed the sheet's parent-gone path dismisses it. A dialog
with no parent is attached to nothing. Wrench's startup dialog has to be
parentless, because at launch Wrench has no window yet.

## Inference is out

The appealing fix is to make ownership automatic: whichever app is launching
owns the parentless dialog it opens. But browsers have no async context. By the
time `customDialog` runs, Wrench's `show()` has awaited four dynamic imports,
and two apps can be launching at once. Guessing the owner would be wrong
exactly when it matters.

So ownership has to be stated. The platform already has a word for "the
lifetime of whoever asked": `AbortSignal`. Timers and bus subscriptions take
one, and the Wren binding generator already treats an `AbortSignal` options
field as caller context, filled in from the calling program's lifetime. Each
process record now gets its own `AbortController`. `getProc(id).signal`
exposes it, and the sweep that tears the record down aborts it first. Every
dialog helper takes `signal?: AbortSignal`.

## Cancelling it would have brought Wrench back

When the signal aborts, what should the dialog do? The obvious answer is to
dismiss it as if the user pressed Cancel. That turned out to be a trap, and an
experiment on a sheet had already shown it.

When a sheet's parent disappears, the sheet resolves `false`. For Text that's
harmless. For Wrench, look at what happens after the dialog:

```ts
if (settings.get().showNewProjectDialog && (await startFromDialog())) return true;
target = await createDraft(wrenchDocumentCfg);   // Cancel → a blank project
```

"Cancel means open a blank project" is correct while the user is present. After
a kill, a resolved Cancel would resume the dead instance's code, create a
draft, and mount a Wrench window. `registerWindow` would then build a fresh
process record for an app nobody launched. The kill would bring Wrench back.

So an aborted dialog is **withdrawn**, not answered. It closes its window and
modal host, clears the one-screen-modal slot and its keyboard-broker handler
(so Escape and Enter aren't swallowed desktop-wide afterwards), and leaves its
promise unsettled for good. That's what happens to any other in-flight work
in a killed process: the `await` never returns because nothing is left to
return to. If the owner is already gone when a dialog is requested, it never
opens.

## Verifying the right things

Counting `.yore-window` elements after the kill isn't enough. The browser
check covered each way this could still fail:

- after `killApp`: no dialog window, no `.yore-modal-host`, and after 3 s still
  no Wrench window and no Wrench process;
- a fresh `confirmDialog` opens and Escape closes it, so the slot and key
  handler were released;
- `quitApp` with the dialog up leaves the same clean desktop;
- the normal flows still work: Cancel opens a blank project, and Examples ▸
  Hello ▸ Open opens the sample.

![The desktop after killApp("wrench") with the fix: no dialog, no backdrop, no Wrench window.](assets/dialogs-that-outlive-their-app/after-kill.png)

The same leak existed in the engine apps' "Can't start" alerts (DOOM, ScummVM,
TIC-80, ClassiCube), which are deliberately parentless so they don't sheet onto
another emulator. They now pass their process signal too. A side effect: a Wren
script's dialogs now close when the script ends, because the generated bindings
pass the caller's signal.

## Lessons

- **A window that no process owns is a leak.** The `app: "dialog"` label read
  like ownership but never meant any.
- **Tearing something down is not cancelling it.** Resolving a dead owner's
  pending promise runs its continuation, and that code assumes the user is
  still there.
- **Use the lifetime primitive you already have.** `AbortSignal` was already
  how the platform said "for as long as the caller lives", in TypeScript and
  in the Wren bindings. Adding it to the dialogs fixed apps and scripts
  together.
