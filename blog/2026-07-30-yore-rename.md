---
title: "The cb/tk/pc → yore rename"
date: 2026-07-30
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-15a19d67-5c12-4bad-b773-c83aa3aa8c4e
pr: https://github.com/codebutler/pc/pull/808
tags: [naming, yore, rename, yorenet]
summary: >
  Landed the Yore rename: DOM, prefs, IDB, Trystero rooms, surf://→yore://,
  Collab→YoreLink, /mnt/yore — and learned that blindly replacing cb. eats
  every local variable named cb.
---

The naming map was already locked in
[`docs/yore-rename-plan.md`](../docs/yore-rename-plan.md). This session was the
sed truck — five hundred files, one clean break, and one class of bug that was
obvious in hindsight.

## What moved

Product chrome now says **Yore** / **YoreOS** / **Yore PC**. Prefixes unified:

- `cb-*` / `tk-*` / `tkw-*` → `yore-*` / `yorew-*` (DOM, CSS, toolkit)
- `cb.*` prefs / bus / debug flags → `yore.*`
- IDB + Trystero `appId` / rooms → `yore-*`
- `surf://` → `yore://` (Surf keeps its app name; claims `schemes: ["yore"]`)
- Collab menu + chip → **YoreLink**
- `/mnt/pc` → `/mnt/yore`; DNS `*.surf.internal` → `*.yore.internal`
- Filer handles **`yfp://`** → `/Network/…`

App names stayed. Chirp still speaks Nostr. WASI wasm still imports the module
named `cb` (`cb.sock_*`) — renaming that without rebuilding busybox/curl wasm
would just break the net bridge.

## The bug: `cb` is a popular variable name

A mechanical `cb.` → `yore.` pass is correct for `"cb.network.state"` and wrong
for:

```ts
const cb = bbox(c);
setBox(c, { x: box.x + (cb.x - old.x) * sx, … });
```

…which became `(yore.x - old.x)` and left `cb` unused. Same pattern for Amp’s
controls bag (`const { store, driver, cb } = opts` → `yore.onPlay()`), Buzz
view callbacks, Burst panels, calendar editors. Lint’s unused-`cb` warnings
were the smoke alarm; a small fixup script restored identifier property access
while leaving quoted prefs keys alone.

Lesson for the next megareplace: **only rewrite `cb.` inside string literals**
(or maintain an allowlist of dotted roots). Bare `cb.` is ordinary JavaScript.

## Screenshots

Desktop icon **PC** → **Yore PC**; Filer root title matches. Sticky note content
still says “welcome to my pc.” — that’s user/VFS copy, not chrome.

## Follow-ups after this PR

Landed in a later commit on the same PR: canonical **https://yore.computer/** (`CNAME`),
WASI import module **`yore`** (busybox/sh/curl rebuilt), 9P tag **`yorevfs`** +
`/mnt/yore` in the TinyEMU guest.

Still parked: Get on YoreNet desktop icon, logo/mark.
