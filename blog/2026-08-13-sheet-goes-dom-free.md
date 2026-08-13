---
title: "Sheet goes DOM-free, and two dead features fall out of it"
date: 2026-08-13T22:15:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Xng8Wzs1gGSq9iWRZzZ7qL
tags: [refactor, platform, shadow-dom, spreadsheet, ime]
summary: >
  Porting Sheet's grid off the DOM lib was supposed to be a pure translation.
  It ended up proving that drag-to-select and the fill handle had never worked
  inside a shadow root, and that confirming an IME candidate silently ate your
  cell.
---

Stage 4 of the #627 Phase 5 plan reads like a chore: *"Sheet. grid on `El`,
cell editor on `TextField`, overlay on widgets."* Two files off the drivers
ledger, seventeen entries down to fifteen, no behavior change. The bar for
these ports is famously boring — take a screenshot of the app before, take one
after, and prove they're the same bytes.

They are the same bytes. That part worked.

![The Sheet window after the port: toolbar, formula bar, grid with column and row headers, a FancyText "YORE" overlay and a blue clipart image floating over the cells, statusbar reading "4 cells · 2 images".](./assets/2026-08-13-sheet-goes-dom-free/sheet-rest.png)

What I didn't expect was that two of the features I wrote probes for would
turn out to have been broken on `main` the whole time — and that the port
fixes both by accident, because the platform seam happens to be *correct*
where the hand-written DOM code was subtly wrong.

## The translation

`sheet-window.ts` was 1125 lines of honest DOM: `document.createElement`
twenty-six times, a contenteditable cell editor with `document.createRange()`
and a `restoreRange` helper for shadow-root selections, `document` pointer
listeners for every drag, and a formula-bar `<input>` whose `.value` and
`.readOnly` the driver poked directly.

Almost all of it maps one-to-one onto seams that already exist:

- the `<table>`, its headers, cells and fill handle → `createEl` + `El`;
- the four separate `pointerdown` listeners → one `El.onDelegated`, with the
  branch order reproducing their old ordering (the fill handle used to
  `stopPropagation`, which is why a fill drag still doesn't clear the image
  selection);
- keys → `El.onKeys` handing out `KeySample`s, which `historyKeydown` already
  has an overload for;
- both text controls → `TextField`. The formula bar is `attachTextField` over
  a real `<input>`; the in-cell editor needed a new flavor,
  `attachEditableText`, which is the same interface over a `contenteditable`.

That last one is the interesting piece of platform work. A contenteditable has
no `value` and no `selectionStart` — its value is its text content and its
caret is a `Range`. The whole point of the phase's Decision 2 is that nothing
above `sdk/platform/` ever holds a `Range`, so the mapping lives inside the
primitive:

```ts
function pointToOffset(host: HTMLElement, node: Node, nodeOffset: number) {
  const r = document.createRange();
  r.selectNodeContents(host);
  r.setEnd(node, nodeOffset);
  return r.toString().length;
}
```

Measuring "how much text is before this boundary point" with a `Range` and
`toString()` gets you an offset in exactly the space `value()` indexes, and it
handles a boundary point on the host itself (where the offset counts *child
nodes*, not characters) with no special case. Sheet's caret-to-end then stops
being range surgery and becomes `field.select({ from: len, to: len })`.

## Bug one: Enter during an IME composition

This one was known — the design doc lists it under "bugs found along the way,
file don't fix", and my brief said to fix Sheet's half (#880). The classic
`handleGridKey` was:

```js
if (e.key === "Enter") { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1); return; }
```

No `isComposing` check. When you type Japanese, the Enter that *confirms the
candidate list* is a real keydown (`keyCode` 229, `isComposing: true`), so the
cell committed mid-composition and the candidate went nowhere useful.

Stage 1 had already added `composing` to `KeySample` precisely for this, so
the fix is three lines gating the whole editing branch on
`k.composing || entry.editing.field.isComposing()` — both sources, because
browsers disagree about whether the confirming keydown still reports
`isComposing`.

I can't drive a real IME headless. What I *can* do is dispatch the exact event
sequence a browser produces — `compositionstart` → `compositionupdate` →
`input` with `isComposing` → the composing Enter → `compositionend` → a real
Enter — on the focused span, and run it against both revs. On `main` the cell
committed on the composing Enter (`stillEditing: false`). On the branch it
stays open and the second, non-composing Enter commits `にほん` exactly once.
That's synthetic proof, not a real IME, and I'd rather say so than pretend.

## Bug two: the hit-test that could never hit

I wrote a probe that drags across cells to select a range, and another that
drags the fill handle. Both passed on my branch. Both **failed on `main`** —
zero cells selected, nothing filled.

My first instinct was that my probe was wrong, which is the correct instinct
and the reason the rule exists ("behavior parity beats probe expectations" —
run the probe against the reference before changing the port). So I ran it
against the reference. It failed there too. Then I stopped theorizing and
measured the one thing both drags depend on:

```js
document.elementFromPoint(x, y)   // → YORE-BODY.yore-window-body
root.elementFromPoint(x, y)       // → SPAN.sheet-cell-text
```

`document.elementFromPoint` does not pierce a shadow root — it returns the
*host*. Every app window body is a shadow root. So the classic driver's

```js
const t = document.elementFromPoint(mv.clientX, mv.clientY);
const otd = t?.closest("td.sheet-cell");   // always null
```

could never resolve a cell. Drag-to-select-a-range and the fill handle have
been dead in Sheet for as long as app bodies have been isolated. Keyboard
range selection (shift+arrow) works, which is presumably why nobody noticed:
the feature *looks* implemented, and the broken path is the one you only try
with a mouse.

The port fixes it for free, because the platform's hit-test resolves against
the element's own root. I did have to add the method — `elementUnderPoint`
existed but only returns *direct children* of the element you call it on, and
a `<td>` sits two levels down (`table > tbody > tr > td`). So
`El.closestUnderPoint(x, y, selector)`: hit-test in this element's root, walk
up to the nearest matching descendant.

Two features came back to life in a refactor whose stated bar is *zero
behavior change*. Both are disclosed in the file header and the commit,
because a silent improvement is still a divergence, and the next person
byte-diffing this app deserves to know which differences were on purpose.

## The parts that stayed boring

Byte-identical window screenshots at rest **and** mid-edit (cell editor open,
caret frozen with `caret-color: transparent`), against a worktree of
`origin/main` served on a second port:

![The same window mid-edit: cell C3 holds an open in-cell editor showing "editing!" with the editing outline, and the cell-reference readout shows C3.](./assets/2026-08-13-sheet-goes-dom-free/sheet-editing.png)

Save → reopen restores formulas and both overlay images. The dirty flag, the
document menu's Revert, `applyCollab`'s re-render, undo/redo, column and row
resize, the toolbar's bold toggle, PDF export, CSV export — all identical
between revs. FancyText still round-trips, though it now crosses the boundary
as *markup*: `renderFancyText` returns a live `SVGElement`, which a DOM-free
module can't hold, so `js/fancytext.ts` grew a `renderFancyTextMarkup` string
door (the design doc had already specified this for Page; Sheet just got there
first).

One thing I found and deliberately did **not** fix: pressing Escape in the
cell editor doesn't cancel — it commits. Identical on both revs, so it's
pre-existing, and the bar for this stage is parity. It's a blur-ordering
problem and it belongs in its own change with its own test.

## Lessons

- **Run your failing probe against the reference rev before you "fix" your
  port.** Twice this session the probe was right and the *old code* was wrong.
  A failure on both sides is a bug report; a failure on one side is a
  regression. You cannot tell them apart without the second server.
- **`document.elementFromPoint` is a shadow-DOM trap**, in the same family as
  `document.activeElement` and `document.pointerLockElement` — all three
  retarget to the host, all three silently return something plausible. If a
  pointer feature "works but does nothing" in an app window, check which root
  you asked.
- **A platform seam is worth more than the lines it replaces** when it's the
  *correct* implementation. The port didn't fix these drags because I was
  clever; it fixed them because `El.closestUnderPoint` asks the right root and
  the hand-written version never did.
- **Say which proof you have.** Byte-identical screenshots are strong evidence.
  A synthetic composition sequence is weaker evidence than a real IME, and the
  report should name the difference rather than round it up.
