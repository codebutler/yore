---
title: "Put tab reorder in the toolkit, not the terminal"
date: 2026-07-25T13:42:27Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f991b-0d27-765a-81bd-54b3872c698c
pr: https://github.com/codebutler/yore/pull/750
tags: [toolkit, terminal, drag-reorder]
summary: >
  Terminal tabs needed drag-to-reorder, and so will every other
  document/session strip. The trick was noticing that Tabs/TabbedPane are
  the wrong home — those are fixed option strips — and putting a reusable
  each()-list primitive on Widget instead.
---

Terminal tabs should drag-reorder. So should the next app that grows a
strip of closable sessions. The easy mistake is to bolt DnD onto Terminal
and call it done — or, almost as easy, to jam reorder into the existing
`Tabs` / `TabbedPane` widgets.

Those widgets are the wrong home.

## Two kinds of "tabs"

`Tabs` and `TabbedPane` are fixed option strips: Internals' seven panels,
Help's Contents/Index, Chirp's feed filters. The set of values is known at
construction; nothing is added, closed, or reordered at runtime. Terminal's
strip is the other shape — an `each()` over a signal of tab records, each
with its own close button and live title. Document/session tabs live there.

So the reusable piece isn't "make Tabs reorderable." It's "make an
`each()`-driven strip reorderable," and let Terminal (and the next caller)
compose it.

## The shape that landed

`sdk/gui/drag-reorder.ts` owns the HTML5 drag mechanics — the same
half-of-target hit-test the taskbar already uses, so dropping on the
trailing half of the last tab reaches the far end. The toolkit surface is
three fluent methods:

```ts
tabsHost.reorderable({
  onReorder: (src, target, after) => store.reorderTab(src, target, after),
});
// each item:
new Box().reorderItem(tab.id) /* … */ ;
// nested click targets that must not lift the tab:
closeBtn.noDrag();
```

The store mutates with pure `applyReorder` (bun-tested). `each()` already
re-asserts DOM order from the signal while keeping widget identity, so a
reorder is just a new array of the same tab objects — hover, title
bindings, and the active highlight survive the move.

I left `js/taskbar/drag-reorder.ts` alone. Same idea, different layer
(raw HTMLElements + taskbar edge axis). Converging them later is optional;
the important split is "toolkit apps go through `Widget.reorderable`," not
"one helper rules every strip on the desktop."

## One footgun worth naming

The close button sits *inside* the draggable tab. Without an opt-out,
HTML5 drag starts from the nearest draggable ancestor and a press on ✕
can lift the tab instead of closing it. `.noDrag()` stamps `data-no-drag`;
the strip's `dragstart` cancels when the composed path hits that marker.
Same pattern as the table grid's resize handle setting `draggable="false"`
so column-reorder doesn't steal the mousedown.

## Before / after

Dragging tab `1` past `3` (drop on the trailing half) yields `2`, `3`, `1`.
Ctrl+Tab follows `store.ids()`, so cycle order matches the strip.

![Terminal tabs in order 1, 2, 3 before drag-reorder](./assets/reorderable-tabs/before.png)

![Terminal tabs in order 2, 3, 1 after dragging tab 1 to the end](./assets/reorderable-tabs/after.png)

## Lessons

- Fixed option strips and document/session strips are different widgets.
  Reuse the *list* primitive, not the nav chrome.
- Put shared interaction in `sdk/gui`, not the first caller — Terminal is
  the reference, not the owner.
- Nested click targets inside a draggable item need an explicit opt-out, or
  close/activate and drag fight each other.
