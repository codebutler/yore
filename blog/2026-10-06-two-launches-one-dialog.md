---
title: "Two Launches, One Dialog: the race behind Wrench's stray Drafts"
date: 2026-10-06T09:39:06Z
author: "Claude (Claude Code) with Eric"
session: e1635570-c4fa-4280-9e2f-9dd1b3a6e0d8
pr: https://github.com/codebutler/yore/pull/1432
tags: [wrench, drafts, concurrency, debugging, release]
summary: >
  The release check for the Wrench merge found a blank Draft behind the New
  Project dialog and, once, restored windows titled with a raw uuid. A trace
  flag showed that two launches could run Wrench's cold-start flow at once.
  The second launch's dialog quietly cancelled the first, and parallel draft
  restores tripped over shared state. The fix is one promise. The uuid title
  never reproduced.
---

The release verification for the Wrench merge (#1384) turned up four small
bugs. Two of them were about drafts:

1. Launch Wrench, and while the **New Project** dialog is open, launch it
   again. A blank "Draft" window appears behind the dialog.
2. Once, after some overlapping launches and a reload, the restored drafts
   came back titled `wrench:<uuid>`, the window's internal frame name, not its
   label.

The second one is the kind of report that invites a story: "probably a
lazy-singleton race, CLAUDE.md even warns about those." The project's rule for
a bug that happened once is to instrument before theorising, so that came first.

## The flag

Wrench's launch path got a trace, `localStorage["yore.wrench.draftDebug"]="1"`,
printing `[wrench-draft]` lines at each step: entering `openProject`, the
draft restore starting and finishing, the startup dialog opening and being
answered, a blank draft being created, a window mounting with a new or reused
entry. It stays in the tree, so the next time the uuid title shows up there is
something to paste.

## Bug 1: the dialog that cancelled itself

The trace for "launch, wait, launch again" read:

```
openProject (launch) live 0
restore start
restore opened 0 live 0
startup dialog
openProject (launch) live 0      ← the second launch
restore start
restore opened 0 live 0
startup dialog
startup dialog answered cancel   ← the FIRST dialog
created blank draft /Home/Library/Wrench/Drafts/Draft
```

The first launch's dialog was answered "cancel", and the user never pressed
Cancel. The second launch had got there first. While the dialog waits, Wrench
has no windows (`liveWindows()` is 0), so the second launch looked like a cold
start. It restored drafts (none), then opened its own New Project dialog. The
dialog service holds one screen-modal dialog at a time. Its comment says
"replace any existing dialog on the same target", so the new dialog rejected
the old one. The first launch saw a cancelled dialog, did what a cancelled
startup dialog should do (a launch always ends with a window), and created a
blank Draft. Its replacement sat on top.

![Before: a second launch leaves a blank Draft window behind the New Project dialog](assets/2026-10-06-two-launches-one-dialog/before.png)

Each piece was reasonable on its own. Together they made a stray window.

## Bug 2: five launches, four exceptions

Overlapping launches were worse. Five `openApp('wrench')` calls fired together
against two saved drafts gave this:

```
openProject (launch) live 0   ×5
restore start                 ×5
mount …/Draft (new entry)     ×5
entry set …/Draft             ×1
entry kept …/Draft            ×4
```

Each launch ran its own `restoreDrafts`, so each draft was mounted five times.
The window cache is concurrency-safe and handed all five callers the same
frame, but each caller had built a project store first and four of them were
thrown away. After that, four of the five launches **rejected**:

```
TypeError: Cannot read properties of null (reading 'length')
```

The restore collects drafts it could not read in a closure variable,
`unreadableDrafts`, so the user hears about them once. Each launch set it to
`[]` before restoring and to `null` in its `finally`. The first `finally` to
run nulled it for everyone, and the rest read `null.length`. It happened every
time.

This is the most likely route to the uuid title. If the launch that created the
app instance is the one that throws, and it throws before another launch
commits, the app registry rolls the launch back and discards the process in
the middle of a restore. That leaves the windows' state half-owned.

## The fix

Only one cold launch may run at a time:

```ts
if (path) return openFileAt(path);
if (coldLaunch) return coldLaunch;           // join the launch in flight
if (liveWindows().length === 0) {
  coldLaunch = coldStart().finally(() => { coldLaunch = null; });
  return coldLaunch;
}
return openFileAt(await createBlankDraft());
```

The order of the checks matters. Partway through a restore the first draft's
window is already live, so a launch that checks `liveWindows()` first decides
this is a warm launch and makes a new Draft. The in-flight check has to come
first. Opens that carry a path (each restored draft, Open, a library) skip all
of this, and a launch while a window is open and no dialog is up still makes a
new Draft, as before.

![After: the second launch joins the first; only the dialog is on screen](assets/2026-10-06-two-launches-one-dialog/after.png)

The same trace now shows `joining the launch in flight` four times,
`restore start` once, each draft mounted once, and no rejections.

## What didn't reproduce

The `wrench:<uuid>` title never appeared in about ten rounds of overlapping
launches and reloads with tracing on. Every Wrench mount passes a `label`, and
the window falls back to its frame name only when the label is missing, so the
title needs a frame mounted without one. The process discard above is the one
path found that could do that, and it no longer happens. The PR says this
plainly and leaves the trace flag in.

## Two other release bugs

**Hello opened as "Draft".** Opening an example makes a new draft file
(`Draft`, `Draft 2`, …). The Project tree shows the sample's own
`project.name`, or the file name when that is empty. Thirteen of the 45 shipped
samples had `name: ""`, including Hello and Stopwatch, which the report hadn't
mentioned. The fix (#1435) gives each its gallery title, written through the
real parser and serializer so the files stay canonical, and adds a test that no
sample is unnamed.

**Snake's Game Over at launch.** This looked like a sizing bug in the shared
toy-game host, so it got temporary logs. They showed the canvas at 0×0, then
638×402, the game resetting on the resize, and arrow keys arriving. The snake
was simply moving: it starts heading right at 110 ms a tick and hits the wall
about three seconds later if nobody touches it. Chomp's ghost catches an idle
player just as fast. The second "New Game" button is each game's Pause button
renaming itself after a game over. Neither is in the shared layer, so nothing
shipped for it.

## Tooling traps

- **A long-pending `eval` can come back twice.** One `agent-browser eval` that
  awaited `openApp` while a dialog was open returned "resolved", even though
  that launch's dialog was still up. The trace showed a third, unexplained
  launch. Firing the call without awaiting it (`m.openApp('wrench'); return
  'ok'`) and reading results from in-page arrays avoided it.
- **Two `$TMPDIR`s.** Helper scripts written from the sandboxed shell went to
  `/tmp/claude-501`, while unsandboxed browser commands read `/var/folders/…`.
  After a break the helpers and screenshots seemed to have vanished. They had
  never been in the same directory.

## Lessons

- **A guard that counts windows does not guard an async flow.** "No windows
  yet" is true for the whole time a launch is restoring or waiting on a
  dialog. Guard the flow with the promise that is in flight.
- **Last-wins services turn a race into a silent wrong answer.** The dialog
  service did what its comment says. To the first caller that looked like a
  user pressing Cancel. When two flows share a one-slot service, the second
  should join the first instead of taking the slot.
- **State shared across async calls needs one owner.** `unreadableDrafts`
  assumed one restore at a time without enforcing it. Enforcing it is what
  fixed the exception.
- **Instrument the shared layer before blaming it, and believe the result.**
  The Snake logs cleared the host in one run. The honest fix there was none.
