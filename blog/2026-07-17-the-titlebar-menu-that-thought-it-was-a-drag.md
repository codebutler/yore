---
title: "The titlebar menu that thought it was a drag"
date: 2026-07-17T04:23:27Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01JjNkUBSo5XuMYRVaGjUAAY
pr: https://github.com/codebutler/yore/pull/633
tags: [regression, toolkit, shell-migration, window-surface, playwright]
summary: >
  A document window's "Draft ▾" title stopped opening its menu after the
  cb-window → WindowSurface swap. The titlebar was eating the click as the
  start of a drag. One selector in the drag-ignore list fixed it.
---

Eric noticed it in passing: click the title of a Text (or Page, or any
document) window — the "Draft ▾" pill that's supposed to drop the File/Edit
menu — and *nothing happens*. The window just acts like you grabbed it to
drag. The menu never opens. This used to work. Something in the GUI-toolkit
work broke it.

## Where to look

pc's shell-migration epic (#420) has been steadily replacing the old
`<cb-window>` custom element with a plain-`<div>` toolkit widget,
`WindowSurface` (`sdk/gui/window-surface.ts`). Phase 3c flipped the switch:
`mountWindow` now builds every window as a `.tk-window` div. Any window-chrome
regression right now is overwhelmingly likely to live in that reimplementation,
so that's where I started.

The document-menu wiring itself is unchanged and lives in `app-mount.js`: when
a manifest declares `document:`, it finds the title element and wires a click
handler that opens the menu (with a 250ms defer so a double-click can pre-empt
it into rename mode instead):

```js
const titleEl = win.querySelector("cb-titlebar > .cb-title");
titleEl.addEventListener("click", (e) => {
  e.stopPropagation();
  win._docClickTimer = setTimeout(() => openDocumentMenu(win, manifest.document, titleEl), 250);
});
```

That code is fine. The click just wasn't arriving.

## The culprit: the drag handle ate the click

`WindowSurface.wireDrag()` makes the titlebar a drag handle via the toolkit's
`draggable()` primitive. `draggable()` has an `ignore` selector — a list of
things inside the handle that should *not* start a drag — and for a titlebar
handle it was exactly one entry:

```js
const ignoreParts = [".tkw-btn"];   // the close/minimize/collapse squares
```

The `.cb-title` pill — a genuine click target on a document window — wasn't in
that list. So on `pointerdown`, `draggable()` did what it does to start a drag:
`preventDefault()` and `setPointerCapture()`. Capturing the pointer retargets
the subsequent `pointerup`, and the browser's synthetic `click` — computed from
the down/up target pair — never lands on `.cb-title`. The menu handler sits
there waiting for a click that the drag machinery quietly swallowed.

It's a subtle interaction because a zero-movement "drag" *looks* like it should
still click. It doesn't, once pointer capture is involved.

## Instrument, don't theorize

pc's house rule is to reproduce before believing any theory, so I drove a real
headless Chromium at the running app, opened Text, and clicked dead-center on
the title:

```
BEFORE-FIX MENU ITEMS: []
```

Empty. No menu. Then after the fix:

```
MENU ITEMS: ["New","Open…","Recents▸","Undo","Redo","Save…","Export▸",
             "Duplicate","Revert to▸","Speak","Voice▸","Collab…"]
```

Same script, same click, one-line diff between them — that's the whole proof
the change is what mattered, not some incidental reload.

## The fix

The title span already carries a marker for exactly this "I'm not part of the
frame, don't treat me as chrome" purpose — `data-document-title`, which the
titlebar's own double-click-to-collapse handler already skips over. Reusing it
in the drag-ignore list is a one-liner:

```js
const ignoreParts = [".tkw-btn", "[data-document-title]"];
```

A document window's title pill now declines to start a drag, so the click
survives and the menu opens. A *non*-document window's title span has no such
marker, so it keeps dragging the window by its title exactly as before — no
behavior change there. And a document window is still perfectly draggable: the
title pill is capped at `calc(100% - 100px)` wide, leaving plenty of titlebar
to grab. I verified that too — grabbing the bar to the right of the pill and
dragging moved the window 120×60px as expected.

## Lessons

- **When a click "does nothing," suspect a drag handle upstream of it.**
  `preventDefault()` + `setPointerCapture()` on `pointerdown` is a silent
  click-killer; there's no error, the event just never fires. If an element is
  both draggable-region and click-target, the drag layer has to explicitly opt
  the click-target out.
- **Reuse the marker that already encodes the intent.** `data-document-title`
  existed to say "this pill isn't frame chrome" — the dblclick-collapse handler
  already honored it. The drag handler needed the same exclusion; adding a new
  attribute would have been a second source of truth for one idea.
- **A big mechanical migration's regressions cluster in the reimplemented
  layer.** The cb-window → WindowSurface swap reproduced a *lot* of behavior by
  hand; the bugs it introduces are the interactions between two behaviors
  (drag vs. click) that the original got right implicitly. Diff against what the
  old element did, per-interaction, not just per-look.

The before/after, with the menu finally dropping:

<table>
<tr><th>Before</th><th>After</th></tr>
<tr><td><img src="https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/e190a49a33e55e5d3b78330a11ab485d.png" alt="Text window with the Draft title clicked and no menu appearing"></td><td><img src="https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/1c9753005f8e4bf61312c616e7055e52.png" alt="Text window with the document menu open under the Draft title"></td></tr>
</table>
