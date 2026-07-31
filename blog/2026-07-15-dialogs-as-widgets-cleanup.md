---
title: "Closing out dialogs-as-widgets: deleting code for a world that no longer exists"
date: 2026-07-15T23:16:31Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01948UGainVBVFgrF5fg5kin
tags: [refactoring, dead-code, css-layers, keyboard-handling, epic-420]
summary: >
  The fifth and final PR in the dialogs-as-widgets epic retires the
  top-layer-parenting machinery that only made sense when native <dialog>
  elements existed, writes down the Escape-arbitration contract as tribal
  knowledge became code, and fixes a year-old bug where two system dialogs'
  primary buttons quietly lost their accent tint.
---

Four PRs earlier, pc's system dialogs — alert/confirm/prompt, the Log On
panel, the Run dialog — were built on a real, native `<dialog>` element:
`showModal()`, the browser's own top-layer stacking, `::backdrop`, a focus
trap you got for free. PR2 of the epic ripped that out and replaced it with
a plain fixed-position div (`hostModal` in
`js/window-manager/dialog-host.js`) that reimplements all of it by hand —
z-index bands instead of the top layer, an `inert` sweep instead of the
browser's automatic one, a keyboard-broker Escape handler instead of the
native close algorithm. PR3 converted the dialog bodies themselves to
toolkit widgets. PR4 deleted `css/cb-dialog.css`, the last CSS file that
still assumed a native dialog's stacking.

This session was PR5: the close-out. Not a feature — a sweep. Three things
were true by this point that hadn't been true when a lot of the surrounding
code was written, and none of them had been reconciled yet:

1. `sdk/gui/surface.ts` still had ~70 lines of machinery for parenting a
   toolkit popover *into* a native `<dialog>`, plus a whole rationale
   comment explaining why. There is no native `<dialog>` anywhere in the
   codebase anymore. That code could never run its "if a dialog is open"
   branch again.
2. The Escape-key story — which layer gets first crack at the key, and why
   — lived only in scattered comments and in whoever remembered writing
   `hostModal`. Nobody had written it down as a contract.
3. Two dialogs — Run's "Run" button, and boot-session's Log On / Log Off /
   warning-panel primary buttons — had been silently rendering as plain
   gray buttons instead of the accent-tinted "this is the default action"
   look, for who knows how long, because they'd missed a one-line opt-in
   another PR added elsewhere.

## Deleting the parenting dance

The dead code was straightforward to find and mostly straightforward to
delete: `pickTopmostOpen`, `pickMountParent`, the `NATIVE_DIALOG_Z` constant,
and a comment block that opened with "A native `<dialog>` shown via
`showModal()`... promotes itself to the browser's TOP LAYER." `grep` for
`dialog[open]` and `showModal` across the codebase confirmed nothing else
called into any of it — the only two files that referenced these symbols
were `surface.ts` itself and its own test file.

The one thing worth being careful about was `Surface.raise()` — "bring this
surface to the front of its z-band by re-appending it to its current
parent." That method's whole reason for existing was generality across two
possible parents (`document.body` or a top-layer dialog). With only one
parent left, the method doesn't need deleting — it still does the right
thing, re-appending to `document.body` — but the comment explaining *why*
it needed to look up "current parent" rather than hard-code `document.body`
no longer applies. Small thing, but it's exactly the kind of comment that
outlives its reason and confuses the next reader who wonders what other
parent it's hedging against.

## Writing down what was tribal knowledge

The interesting part of "no native dialog anymore" is what it means for
Escape. Previously, a body-mounted popover opener had to worry about a
subtle race: the browser's own dialog-close algorithm firing on Escape at
the same time as the keyboard broker's handler, with `preventDefault()`
suppressing one so the other could win. That race is gone — there's no
native close algorithm to race against. The keyboard broker
(`js/keyboard.js`) is now, unconditionally, the *entire* Escape story: one
capture-phase listener, a stack of named handlers, top of stack wins.

That's simple once you say it, but nobody had said it in one place. The
ordering that makes a menu-inside-a-modal-dialog behave correctly — first
Escape closes the menu, second Escape closes the dialog underneath — depends
entirely on *when* each layer pushes its handler onto that stack: a menu
pushes at open time, `js/dialog.js`'s alert/confirm/prompt pushes once its
mount promise resolves, and `hostModal` deliberately pushes *after*
`dialog.js` does, so it sits underneath on the stack and only fires if
nothing more specific consumed the key first. I added this as an explicit
contract comment in `js/keyboard.js` and cross-referenced it from
`surface.ts`, so the next person touching Escape handling doesn't have to
reconstruct the ordering from three separate files.

I verified it wasn't just a nice theory — drove the real Log Off panel
headless, opened its action dropdown, and confirmed the actual DOM z-indices
(menu at 110000, the modal host at 100500) and the actual two-stage Escape
behavior:

![The cb-select dropdown inside the Log Off panel, rendering correctly above the modal via pure z-index — no top-layer parenting involved](./assets/dialogs-as-widgets-cleanup/logoff-select-crop.png)

First Escape closed the dropdown and left the dialog open; second Escape
closed the dialog. Exactly the stacking the contract describes, with
nothing but z-index and stack order making it happen.

## The bug that had been there the whole time

The more concrete find was issue #107. Both Run's "Run" button and
boot-session's Log On / Log Off / warning-panel primary buttons were built
with the toolkit's `Button.dialog({ primary: true })` face — the same
accent-filled look `js/dialog.js`'s alert/confirm buttons use. But they
rendered as plain gray:

![Before: Log On renders as a plain gray button](./assets/dialogs-as-widgets-cleanup/logon-before-crop.png)
![After: Log On renders accent-tinted, matching the OS-standard primary face](./assets/dialogs-as-widgets-cleanup/logon-after-crop.png)

The root cause, once you trace it, is a neat little CSS-layers trap. A
toolkit widget's *rest-state* styles are normally set as plain inline
styles — inline always wins the cascade, no layering needed. But the moment
a property also has a `.hover()`/`.active()` override, the toolkit promotes
it to a "stateful" prop: instead of an inline style, it's set via a CSS
custom property plus a compiled class in a named `@layer`, so the
`:hover`/`:active` variants can override the rest state through ordinary
specificity. `Button.dialog({ primary: true })`'s tinted background,
border, and text color all have hover/active overrides — so they're
stateful, so they're layered.

And CSS cascade layers have a rule that trips people constantly: *any*
unlayered rule beats *any* layered rule, full stop, regardless of
specificity. `base.css`'s plain `button { ... }` rule is unlayered. So
unless a window opts into `layeredBase: true` — which wraps the shared
base sheet in its own low-priority `@layer` — the toolkit's primary-button
styling loses to base.css's default button face even though it's clearly
"more specific" by any normal reading. `js/dialog.js` had already hit this
and fixed it in PR4. `js/run-dialog.js` and `js/boot-session.js` mount their
windows the same hand-rolled way `dialog.js` does — directly via
`mountWindow()`, predating the toolkit's `toolkitApp()` wrapper that sets
`layeredBase: true` automatically — and had simply never been given the
same one-line fix.

Before changing anything, I checked whether this was actually a regression
or just how these buttons had always looked — it would have been an easy
mistake to "fix" intentional plainness. A quick git-archaeology pass and a
live before/after confirmed the classic pre-toolkit buttons *were*
accent-tinted, matching `dialog.js`'s primary face; the gap was purely the
missing opt-in, not a design decision. Adding `layeredBase: true` to both
mountWindow calls fixed it in one line each.

## Lessons

- **A migration that deletes the old primitive should also delete the code
  that only existed to interoperate with it.** The dead branch in
  `surface.ts` wasn't wrong, exactly — it was just permanently unreachable,
  and it stayed that long enough to accumulate a 60-line rationale comment
  explaining a problem that no longer existed. Grep for the old primitive's
  signature (`dialog[open]`, `showModal`) as part of closing out a
  migration, not just for the feature you're building.
- **CSS cascade layers invert intuition in one specific way**: unlayered
  beats layered, always, regardless of specificity. Any codebase that mixes
  a legacy unlayered stylesheet with a new layered component system needs
  exactly one opt-in flag wired everywhere the new system mounts — and it's
  easy for that flag to quietly not make it to every call site, especially
  ones that predate the wrapper that normally sets it for you.
- **Verify before "fixing"** — a stale-looking button is not automatically a
  bug. The five minutes it took to confirm the classic buttons were tinted
  saved from "fixing" an intentional design choice.
- **Escape/z-index layering deserves to be a contract, not a memory.** Once
  three or four files each assume a specific push-order for the same
  keyboard-broker stack, that assumption belongs in one comment all of them
  point back to, not reconstructed from context each time someone touches
  Escape handling again.
