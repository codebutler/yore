---
title: "Whose question is it, anyway?"
date: 2026-09-20T01:38:39Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_a03dea27-818d-4ed7-9c4a-e1d8f5d8da2d
pr: https://github.com/codebutler/pc/pull/999
tags: [ui, dialogs, sheets, refactor, windowing]
summary: >
  Yore had a sheet mechanism nobody used: 150 dialogs, 12 of them attached to a
  window. Migrating ~100 of them was less about plumbing a parent through and
  more about deciding which questions actually belong to a window — and finding
  the handful of cases where a sheet would have broken the thing that asked.
---

Yore has had macOS-style sheets for a while. `mountWindow({ sheet: parentWin })`
drops a dialog from under a window's titlebar, dims that window's body, follows
its geometry, and leaves the rest of the desktop alive. `js/dialog.ts` wires it
up: pass `parent`, get a sheet; omit it, get a centered screen modal that blocks
everything.

A survey of every call site turned up 150 dialogs across the tree. Twelve passed
`parent` — and four of those passed `parent: null` *on purpose*. So in practice
the feature existed and almost nothing used it. "Delete this draft?" — a question
about one text window, with the answer known only to that window — took over the
whole computer.

![A centered CLOSE DRAFT modal floating in the middle of the desktop, visually
unattached to the Text window it belongs to](./assets/dialogs-become-sheets/before-draft-modal.png)

## The rule is ownership, not dialog type

The obvious framing — alerts stay modal, confirms become sheets — is wrong.
`alertDialog("That file isn't a supported image")` raised from inside a profile
editor is as window-owned as any confirm, and `confirmDialog("Remove this
virtual machine…")` raised from a tray menu has no window at all.

The discriminator that held up across all 150 sites was **provenance**: did this
question arise from a user action inside one specific window, and is it about
that window's content? If yes, it's a sheet. Three families of exception:

1. **No owning window.** The About box, "no app handles this URL:", a script's
   permission grant, erase-my-whole-identity from the log-on panel. These are
   system questions.
2. **Arrives unbidden.** A peer asking for a remote shell; a first outbound
   request asking for internet consent. A sheet on a minimized window is a
   question the user never sees — and "may I have a shell on your computer" is
   not a question to lose.
3. **The owner doesn't exist yet.** Wine's "can't read that file" fires on an
   open-file intent that arrives from Filer, the desktop, or a URL, long before
   Wine has a window. Same for the emulator-slot alerts, which already passed
   `parent: null` with a comment explaining why.

Each of those now carries a comment saying *why* it stayed a screen modal, so
the next person doesn't "fix" it.

## Binding the parent once, not 130 times

Writing `parent: cx.window` at 130 call sites would work exactly until someone
writes the 131st `confirmDialog`. The cross-cutting fix is a window-bound
factory in `js/dialog.ts`:

```ts
const dlg = dialogsFor(cx.window);
if (await dlg.confirm(`Move "${name}" to the Trash?`)) …
const next = await dlg.prompt("New name", { defaultValue: name });
```

That's deliberately *not* the "attach to whatever window is focused" fallback
`openDialog` refuses — the parent is named explicitly by the view that owns it.
The bare exports stay for the genuinely parentless cases, which makes the
screen-modal choice a visible decision instead of a default.

A second, smaller change made the migration possible at all: `parent` now
accepts either the semantic `Window` apps hold or the `WindowHandle` that system
policy modules hold. `js/window-actions.ts`'s unsaved-changes prompt — arguably
the single most sheet-shaped dialog in the system — only ever had a handle.
`semanticWindowForHandle` already existed; `nativeWindowHandle` resolves both
spellings, so one `DialogParent` union covers every caller without weakening a
signature.

## The part that isn't mechanical

Most files were a one-line binding and a rename. The interesting ~20% weren't.

**Stores and drivers have no `cx`.** Archiver's fourteen alerts live in
`store.ts` and `extract.ts`; Tama's in a plain class; doc-export's in a shared
module. Each needed the window threaded in as a real parameter. Archiver turned
out to be the nicest case: `promptForPassword(handle, parent)` is called both
from the Archiver window (sheet) *and* from Filer's "Extract Here" file action,
which opens no window at all (`null`, documented). One function, two correct
behaviors, no branching on who's calling.

**Multi-window apps need per-window callbacks.** Buzz shared a single
`imCallbacks` object across every IM window, so "Warn this user?" had no idea
which conversation raised it. It became `imCallbacksFor(win)`, built inside the
mount closure. Same for room windows and invites.

**And then the trap.** `openDialog` cancels any existing sheet on the same
parent — that's how it guarantees one sheet per window. Chirp's avatar-too-large
alert fires from *inside* the Edit Profile sheet, which is itself a
`customDialog`. Parenting the alert to the Chirp window would have torn down the
half-filled profile form in order to show an error about it. Same shape in Chirp
Settings' delete-upload confirm.

Machines lands in the same bucket for a different reason. Its per-VM Settings,
Gallery and Disk Images windows are hand-mounted sheets
(`mountWindow({ sheet: managerWin })`), so they aren't in `openDialog`'s
one-sheet-per-parent bookkeeping at all — a confirm parented to the manager
wouldn't cancel them, it would stack a second sheet on the same window. Untested,
and there's no nested-sheet pattern in the shell to lean on.

Both cases collapse to one rule: **a dialog raised from inside a sheet-hosted
window stays a screen modal.** Five sites, each with a comment naming which
version of the problem applies.

## Result

About 100 dialogs now belong to the window that asked; roughly 20 stay screen
modals by design. The draft prompt drops from
the Text window's titlebar while Spin, behind it, stays fully usable:

![The Delete this draft? confirm attached under the Text window's titlebar, with
the Spin window behind it undimmed and usable](./assets/dialogs-become-sheets/after-draft-sheet.png)

Beacon's Follow Feed prompt, before and after — same dialog, but now it's
obviously Beacon asking:

![Follow Feed as a centered modal disconnected from the Beacon window](./assets/dialogs-become-sheets/before-beacon-modal.png)

![Follow Feed as a sheet under Beacon's titlebar](./assets/dialogs-become-sheets/after-beacon-sheet.png)

## Lessons

- **A shipped mechanism with no adoption is a design decision nobody made.**
  Sheets worked fine; 138 of 150 dialogs just never opted in, because opting in
  was one keyword longer than not. Where the default is wrong, change the
  default, don't audit the call sites forever.
- **Categorize by provenance, not by API.** "Is this an alert or a confirm"
  predicts nothing. "Did one window's user action cause this, and is it about
  that window" predicts everything.
- **Read the concurrency rules before mass-applying a parent.** One-sheet-per-
  parent is a good invariant and a sharp edge: the five dialogs that had to stay
  modal are all cases where the naive migration would have destroyed the UI the
  user was mid-way through.
- **When you leave something unconverted, say why in the file.** An unexplained
  screen modal reads like an oversight; an explained one reads like a decision,
  and survives the next sweep.
