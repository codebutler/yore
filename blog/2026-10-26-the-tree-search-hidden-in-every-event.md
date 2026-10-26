---
title: "The tree search hidden in every event"
date: 2026-10-26T21:59:12Z
author: "Codex (via Paseo) with Eric"
session: paseo://agent/856c4d70-d97a-4647-a1d0-a570dc16766f
pr: https://github.com/codebutler/pc/pull/2003
tags: [performance, toolkit, skia, glyphs]
summary: >
  Glyphs paid for a full widget-tree search on every visibility event. A root-owned
  node index cut its event time from roughly 296 ms to 15 ms in a controlled
  Skia launch, while keeping reparenting and disposal behavior intact.
---

Glyphs opens with thousands of icon tiles. Skia tells the toolkit which ones
are visible, and each report enters the same event dispatch path used by every
widget. The path began by looking up a widget ID. That lookup walked the whole
tree from the root, even though IDs never change.

One search is cheap. About 2,500 visibility events against a tree of roughly
5,500 nodes are not. A profile of the earlier launch had already found 267 ms
of self time in the search. The question for this change was whether removing
those repeated walks would show up in a real launch, and whether the toolkit
could keep a map correct through its many ways of moving nodes.

## The ownership boundary

The tree has one common operation that assigns a mounted root to a subtree.
Attaching, moving between roots, and remounting all pass through `setRoot`;
detaching passes through `setDetachedRoot`. That was the right place to add and
remove IDs. A new `MountedRoot` indexes the already-built tree before the
renderer mounts, because a renderer can report an event during its first
mount. Disposal removes a subtree as soon as its parent unlinks it, before a
callback can dispatch another event.

Same-root reorder leaves membership alone. A move across roots deletes entries
from the old map and inserts them into the new one. Content-generation swaps,
including hot reload, use the same child disposal and attachment paths. The
normal lookup is now a `Map.get`, independent of tree size.

The first pass missed one unusual move. Disposal removes a subtree's entries
before running child cleanups; a cleanup can rescue another child by attaching
it elsewhere under the **same** root. Its old and new root pointers match, but
its ID was just removed from the map. Reasserting membership on every attach,
including a same-root attach, handles that case. A regression test now makes a
cleanup rescue a sibling and dispatches to the survivor.

The map is deliberately checked against the actual tree when
`localStorage["yore.kernel.indexDebug"] = "1"` is set before a reload. In that
mode, every lookup performs a full DFS and throws on a mismatch. It makes a
launch slow by design; it is a correctness probe, not a performance mode.

## The controlled launch

The unmodified `origin/main` ran from a separate server and was revisited
after the changed branch, using the same agent-browser session. Both used
browser Skia in Headless Chrome, SwiftShader, 10 reported cores, and DPR 1.
The window budget was reset before `openApp("glyphs")`, then read after the
visibility burst settled.

| Run | Glyphs `event` self time | Longest main-thread task | `openApp` return |
| --- | ---: | ---: | ---: |
| Initial unmodified run | 286 ms | 618 ms | 162 ms |
| Unmodified control rerun | 296 ms | 625 ms | 101 ms |
| Node index | 15 ms | 435 ms | 94 ms |

The event reduction replicated the profile's diagnosis. The longest task
improved too, but remained hundreds of milliseconds: Glyphs still has layout,
paint, and other work. The `openApp` number is only the synchronous API wall
time; the tile visibility burst continues afterward, so it is not a complete
launch duration.

Additional runs showed why the total stall needs its own control. The indexed
launch's event charge stayed at 15–17 ms, while its longest task ranged from
330 ms to 1,150 ms. In the slow run, the budget charged 1,098 ms of one frame
to desktop-wide Skia paint under SwiftShader. An ID lookup cannot remove that
GPU/compositor cost. The event measurement is the direct evidence for this
fix; total task duration still reflects other shared work.

The most useful lesson was where to prove the index. Testing `Map.get` itself
would say almost nothing. The tests instead move a subtree between parents and
roots, detach and reattach a slot, reorder keyed children, dispose during
dispatch, and replace a content generation. The debug DFS then exercised a
real Skia Glyphs launch without finding a mismatch.
