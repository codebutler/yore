---
title: "Dragging a live shell between windows"
date: 2026-08-14T00:45:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01EAMVi2jMbjXEJg16mjjSQf
tags: [terminal, toolkit, drag-and-drop, ui]
summary: >
  Terminal tabs already reordered inside a window; making them move between
  windows was mostly plumbing — until a stale variable in the shared drag
  primitive quietly made the donor strip stop recognizing anyone else's drags.
---

Terminal tabs could already be dragged around inside their own window. Eric
asked for the obvious next thing: drag one into *another* Terminal window.

The interesting part isn't the drag. It's what's on the other end of it. A
Terminal tab is not a row in a list — it owns a running shell session, a
renderer (Ghostty or xterm.js) with its whole scrollback, an OSC-133 prompt
gutter, and a screen element. "Move a tab" has to mean *move that*, alive. If
the answer had been "spawn a fresh shell in the destination window and close the
old one," the feature would be a lie.

## The shape it wanted to be

Each Terminal window is fully independent: its own store (the reactive tab
metadata), its own driver (`terminal-window.ts`, which owns the heavy per-tab
objects in a `Map`), its own window. There is no shared model to mutate — which
is the right design, and also exactly what makes a cross-window move interesting.

The strip already rides a shared toolkit primitive, `sdk/gui/drag-reorder.ts`,
which mints a *private* drag MIME per wired strip specifically so strips can't
interfere with each other or with a VFS file drag. That isolation is the thing
standing between the two windows, and it's also the knob: hand every Terminal
strip the *same* mime, and add one new callback for the case the primitive
couldn't previously express — a drop whose drag started somewhere else:

```ts
onAdopt?(srcId: string, targetId: string | null, after: boolean): void;
```

`targetId` is null when the drop lands on the strip's empty space, which means
"append at the end" — worth supporting, because the empty space to the right of
the tabs is a big, obvious target and a tab bar that ignores it feels broken.

Everything downstream fell out of that. The driver grew a `detachTab` that
unmounts *only* the screen element — the session and renderer keep running,
untouched — and an `adoptTab` that re-mounts it in the receiving window. The
store grew an `insertTab` and, because tab ids used to be per-window `t1`, `t2`,
a `mintId` that prefixes a per-window sequence so an adopted `w1t2` can't collide
with its new home's `w2t2`. Emptying the source window closes it, the way
dragging out a browser's last tab does.

![Two Terminal windows side by side; a tab is being dragged from the left window and an accent bar marks the drop position in the right window's tab strip](./assets/2026-08-14-dragging-a-live-shell-between-windows/drop-indicator.png)

## Two things that only showed up in a real browser

The first was cosmetic and immediate. The tab landed, the shell was live, and
the destination window looked *slightly wrong* — desktop icons faintly ghosting
through it. Measuring instead of squinting: `opacity: 0.92`, which is
`window-surface.ts`'s dim for `.fade-in.visible:not(.active)`. The window had
never been activated. Starting the drag activated the *source* window, and
nothing in the drop path ever raised the destination. One `chrome.activate()` in
the adopt handler; the dim, the ghosting, and the "why doesn't my typing go
there" all went away together.

The second one was a real bug, and it took an instrumented run to find. The
first cross-window move worked. Dropping a tab onto a strip's *empty space*
did not — silently. The Playwright run said `dragover` fired 9 times on the
target strip and `drop` fired 0 times, which is the browser telling you very
precisely that nobody called `preventDefault`, which meant my "is this drag
foreign?" test was returning "local."

The test was `dragId === null`, where `dragId` is set on `dragstart` and cleared
on `dragend`. And the donor strip's `dragend` never arrives — because a
successful donation removes the dragged element from the DOM as part of the drop,
so the delegated listener on the strip never sees the event. `dragId` stays set
forever. From then on that strip believes every drag is its own, and quietly
refuses everything from its neighbors.

The fix is to stop trusting a flag when you can check the world:

```ts
function localDragId(): string | null {
  if (dragId && itemEl(host, dragId)) return dragId;
  dragId = null;
  return null;
}
```

If the item you think you're dragging isn't in this strip anymore, you're not
dragging it. Self-healing, and it costs one selector query per `dragover`.

![The two windows are now one: the moved tab is active in the receiving window with its scrollback intact, showing the echo command run before the move; the emptied source window has closed](./assets/2026-08-14-dragging-a-live-shell-between-windows/after-move.png)

That second screenshot is the whole feature in one frame. The `echo hello from
tab 2` was typed in the *left* window before the drag; it's still there, in the
right window's scrollback, in a shell that never restarted — and the source
window, having lost its last tab, closed itself.

## What the review caught: closures that belong to a window

I'd been thinking about the *objects* that move — session, renderer, screen —
and not about the *closures* pointing at them. Code review (Codex's bot, of all
things) found two places where that gap bites, and both were real.

`newTab` registers `renderer.onTitle(...)`, and mine wrote the new title via
`store.getTab(id)` — the store of the window the tab was created in. After a
move, that lookup returns undefined and the tab silently stops tracking its
shell's title. The fix is to stop looking it up at all: the tab *record* travels
with the tab, so write through it. Same class of problem, worse blast radius,
with `renderer.onKey(handleKey)`: `handleKey` closes over one driver, so after a
move ⌘W tried to close the tab in the window it came from, and ⌘T opened tabs
there. Adoption now re-binds the key handler to the receiving driver.

The second one is a race I would not have thought to look for. Drag a tab out
while its shell is still opening — easy with a Linux or remote session, which
take seconds — and the donor's `await OPENERS[shell](...)` eventually resumes,
checks `heavy.has(id)`, sees the tab is gone, and helpfully kills the session and
renderer that the *other* window is now displaying. "Not in my map" was standing
in for "closed," and after this change those are different things. The record
carries an explicit `closed` flag now, set only by the kill path.

The rule underneath both: when a thing can change owners, audit every callback
registered against it for which owner it captured.

## Lessons

- **A boolean flag about an in-flight interaction is a liability if the
  interaction can end by deleting its own subject.** HTML5 `dragend` is not
  guaranteed to reach a delegated listener when the drop removes the element.
  Derive the state from the DOM you can still query.
- **`dragover: 9, drop: 0` is a complete diagnosis.** Ten lines of counters in
  `page.evaluate` beat re-reading the handler for the third time. The browser
  will tell you whether it thinks a drop is allowed if you ask it.
- **"Looks slightly off" is measurable.** `getComputedStyle(win).opacity` →
  `0.92` → grep → an inactive-window rule → a missing `chrome.activate()`. Don't
  theorize about a rendering artifact you can read a number for.
- **When a thing can change owners, audit every callback registered against it.**
  Objects move easily; the closures pointing at them do not.
- **Widen the shared primitive, not the app.** The cross-strip hand-off lives in
  `drag-reorder.ts` with a documented opt-in, so the next app with two tab bars
  gets it for free — and a strip that doesn't pass `onAdopt` still rejects
  foreign drags exactly as before.
