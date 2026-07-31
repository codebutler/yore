---
title: "A search box for Wine's 61 programs"
date: 2026-07-17T04:10:23Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01VKm7hpiaeds5RVFN9enqmm
tags: [wine, toolkit, ui]
summary: >
  The Wine app selector lists 61 demo programs behind a category sidebar.
  Adding a live search field was a five-line change — because the toolkit
  already had every piece.
---

Wine's main window is an application selector: a category sidebar on the left,
a table of 61 downloadable Windows demo programs on the right. Scanning it for
a specific program means either knowing which category it lives under or
eyeballing the whole list. Eric asked for the obvious fix — search.

## The change that wasn't really a change

The interesting thing about this one is how little there was to do. The catalog
view was already built on the `sdk/gui/` toolkit, and it already modelled
filtering the right way: the table isn't fed a static array, it's fed a
`computed` that folds the sidebar's selected category over the raw rows.

```ts
const filtered = computed(() =>
  group.get() === ALL ? rows.get() : rows.get().filter((r) => r.demo.group === group.get()),
);
```

Adding search meant adding a second signal to that same fold. A `query` signal,
a `.trim().toLowerCase()`, and an `includes` over the program label and
category:

```ts
const q = query.get().trim().toLowerCase();
if (q) list = list.filter(
  (r) => r.demo.label.toLowerCase().includes(q) || r.demo.group.toLowerCase().includes(q),
);
```

Because everything downstream — the table data feed, the selection tracking,
the row highlight — already reacts to `filtered`, nothing else had to move. The
search composes with the category filter for free: pick "DirectX SDK Samples"
in the sidebar *and* type "tunnel" and you get the intersection, no extra code.

The widget itself was already in the box, too. `SearchField` is a toolkit
component (magnifier icon, bare input, a clear button that appears once you've
typed) that takes exactly one argument: the signal to write into. Drop it in the
toolbar after the spacer so it sits at the right edge, hand it the `query`
signal, done.

```ts
const search = new SearchField(query, { placeholder: "Search programs" }).w(200);
const toolbar = new Toolbar().child(openBtn).child(runBtn).child(removeBtn)
  .child(new Spacer()).child(search);
```

![Wine selector filtered to "3d", showing the D3DIM DirectX samples](./assets/wine-selector-search/wine-search.png)

## The lesson

This is the payoff the toolkit port keeps promising: when the data model is a
signal-driven `computed` and the widgets are reactive, a feature like search is
additive. You extend the fold and drop in a component; you don't rewire the
render path, because there is no render path — Solid updates the retained DOM in
place. The whole diff was one import, one signal, four lines in the filter, and
one widget in the toolbar.

The honest caveat: this only *felt* trivial because someone did the hard part
earlier. On a classic template-plus-imperative-DOM app, "add a search box" is a
new input element, a keyup handler, a re-render function, and a bug where the
selection state desyncs from the filtered list. The reactive version can't have
that bug, because selection is derived from `filtered`, not stored alongside it.
Boring is the goal.
