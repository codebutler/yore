---
title: "The cb/tk/pc → yore rename"
date: 2026-07-31T00:33:10Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-15a19d67-5c12-4bad-b773-c83aa3aa8c4e
pr: https://github.com/codebutler/yore/pull/808
tags: [naming, yore, rename, yorenet]
summary: >
  Landed the Yore rename: DOM, prefs, IDB, Trystero rooms, surf://→yore://,
  Collab→YoreLink, /mnt/yore, then pass-2 (Yore6, icons/yore, js/yorelink,
  yore_* C symbols). Learned that blindly replacing cb. eats locals named cb.
---

The naming map was already locked in
[`docs/yore-rename-plan.md`](../docs/yore-rename-plan.md). This session was the
sed truck — five hundred files, one clean break, and one class of bug that was
obvious in hindsight.

## What moved

Product chrome now says **Yore** / **YoreOS** / **Yore Computer**. Prefixes unified:

- `cb-*` / `tk-*` / `tkw-*` → `yore-*` / `yorew-*` (DOM, CSS, toolkit)
- `cb.*` prefs / bus / debug flags → `yore.*`
- IDB + Trystero `appId` / rooms → `yore-*`
- `surf://` → `yore://` (Surf keeps its app name; claims `schemes: ["yore"]`)
- Collab menu + chip → **YoreLink**
- `/mnt/pc` → `/mnt/yore`; DNS `*.surf.internal` → `*.yore.internal`
- Filer handles **`yfp://`** → `/Network/…`

App names stayed. Chirp still speaks Nostr. First pass left the WASI import
module as `cb` and the C shims as `cb_*` — renaming those without rebuilding
busybox/curl wasm would just break the net bridge (fixed in the follow-up
commits below).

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

Desktop icon **PC** → **Yore Computer**; Filer root title matches. Sticky note content
still says “welcome to my pc.” — that’s user/VFS copy, not chrome.

## Follow-ups on the same PR

1. Canonical **https://yore.computer/** (`CNAME`), WASI import module **`yore`**
   (busybox/sh/curl rebuilt), 9P tag **`yorevfs`** + `/mnt/yore` in the TinyEMU
   guest.
2. Pass 2 of the agreed leftovers:
   - **Yore6** — `cb6-addr` → `yore6-addr`, `isYore6Address`, status field
     `yore6`, debug `yore.vnet.yore6Debug`. Wire prefix stays
     **`fdcb:0000:0009::/48`** (golden vectors freeze the bytes).
   - **`img/icons/pc` → `img/icons/yore`** (in-house sprites + favicon paths).
   - **`js/collab` → `js/yorelink`**, `createDocCollab` → `createYoreLink`,
     rule file `yorelink.md`.
   - C shims **`cb_net.c` / `cb_spawn.c` → `yore_net.c` / `yore_spawn.c`**,
     symbols `__yore_*` / `yore_spawn*` / `yore_sock_*` (wasm `import_name`s
     stay `spawn` / `sock_*`); ash patches + rebuilt wasm.
   - ISO builder `FIXED_ID` **`"PC"` → `"YORE"`**.

Still parked: Get on YoreNet desktop icon, logo/mark.
