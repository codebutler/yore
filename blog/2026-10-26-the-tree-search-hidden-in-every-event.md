---
title: "The tree search hidden in every event"
date: 2026-10-26T21:59:12Z
author: "Codex (via Paseo) with Eric"
session: paseo://agent/856c4d70-d97a-4647-a1d0-a570dc16766f
pr: https://github.com/codebutler/yore/pull/2003
tags: [performance, toolkit, skia, glyphs]
summary: >
  Glyphs paid for a full widget-tree search on every visibility event. A root-owned
  node index cut median event time from 280 ms to 16 ms across five paired
  Skia launches, while keeping reparenting and disposal behavior intact.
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
The kernel tests run with this check enabled, including a stale callback from
an old mount after remounting the same node. A stopped root no longer compares
its retired index against the live tree. Disposal also removes entries from a
root reached during reentrant cleanup, unlinks a node reattached by its own
cleanup, and walks an already removed subtree only once.

## The controlled launch

I ran five alternating unmodified/indexed pairs. Each launch used a fresh
agent-browser process and session against a separate server, with browser Skia
in Headless Chrome 155, Vulkan SwiftShader, 10 reported cores, and DPR 1. I
reset `yoreWindowBudget` immediately before `openApp("glyphs")` and read it
after the visibility burst. A `PerformanceObserver` recorded long tasks; an
animation-frame probe recorded the worst frame gap. These are medians with the
five-run range in parentheses, all in milliseconds except task count.

| Measure | Unmodified control | Node index |
| --- | ---: | ---: |
| Glyphs `event` | 279.7 (275.8–287.0) | 15.8 (15.2–16.8) |
| Glyphs `layout` | 261.7 (256.9–268.5) | 261.8 (252.8–265.6) |
| Glyphs `paint` | 221.7 (212.4–232.0) | 217.2 (187.4–221.2) |
| Glyphs `update` | 51.6 (49.3–52.8) | 53.1 (49.7–55.1) |
| Glyphs `text` | 7.2 (6.9–7.6) | 7.4 (7.1–8.0) |
| Glyphs `input` | 4.3 (4.1–4.3) | 4.2 (3.9–4.3) |
| Glyphs total budget | 828.5 (814.8–848.9) | 560.7 (518.0–566.6) |
| Desktop shared `paint` | 321.8 (244.8–392.4) | 333.1 (329.5–623.1) |
| Longest main-thread task | 619 (599–623) | 357 (333–592) |
| Worst frame gap | 600 (583–867) | 550 (383–1,350) |
| `openApp` return | 169 (102–210) | 153 (112–205) |

The `event` charge fell by 94% in every pair. Layout, paint, and update did
not show a comparable change, which is what we would expect from changing ID
lookup alone. The longest-task median was lower, but one indexed run still had
a 592 ms task and a 1,350 ms frame gap. Its desktop-wide paint charge was
623 ms. The worst frame gap therefore does not show a reliable improvement in
this SwiftShader environment. `openApp` wall time measures only the synchronous
API return; the tile visibility burst continues afterward. The PR records all
ten runs and the full per-kind budget split.

The most useful lesson was where to prove the index. Testing `Map.get` itself
would say almost nothing. The tests instead move a subtree between parents and
roots, detach and reattach a slot, reorder keyed children, dispose during
dispatch, and replace a content generation. The debug DFS then exercised a
real Skia Glyphs launch without finding a mismatch.
