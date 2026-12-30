---
title: "The phantom Home inside Home"
date: 2026-07-24T15:14:23Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f941b-66da-7955-a302-b684acc38dbe
pr: https://github.com/codebutler/yore/pull/746
tags: [filer, desktop, vfs, aliases]
summary: >
  Filer showed a Home shortcut when browsing Desktop — a VFS alias living at
  /Home/Desktop/Home. Promoting Home to a desktop built-in (like PC) removed
  the phantom and cleaned up any leftover /Home/Home self-alias.
---

# The phantom Home inside Home

Eric reported that Filer was rendering a phantom Home directory inside Home.
On a fresh boot, `/Home` itself looked fine — Desktop, Documents, Library, the
usual suspects. The ghost only appeared one level deeper: open Desktop in
Filer and there it was, a house icon labelled **Home**, sitting next to Amp
and Buzz.

## Where it actually lived

The desktop seed wrote a real VFS alias at `/Home/Desktop/Home` pointing at
`/Home`. That matches classic Mac "Home on the Desktop" UX for the wallpaper
view — but Desktop is also a normal folder. Browse it in Filer and the alias
shows up as a file. From the user's point of view: Home → Desktop → Home
again. A loop that looks like a rendering bug.

Worse, you could drag that alias up a level. `dropOnFolder` happily moved it
to `/Home/Home`, and then the phantom sat in the Home listing itself — an
alias to the folder you were already in.

PC, Network, and Trash were already desktop **built-ins** (DOM-only tiles,
not VFS records). Home should have been the same shape all along.

## The wrong rabbit holes

I spent a long time proving `/Home` had no child named Home on a clean IDB,
staring at `places-tree.ts`, and wondering about WASI path joining (`/Home`
+ relative `Home` → `/Home/Home` — a real footgun, just not this one). Fresh
Playwright sessions kept coming back clean. The baffled reply from Eric was fair:
the bug was sitting in Desktop the whole time, not in the Home root listing.

## The fix

- Drop Home from `DESKTOP_ITEMS`; bump the desktop seed to v24 so existing
  desktops re-seed without the alias.
- Add a `home` built-in next to PC/Network (opens `/Home`, `px-home` glyph,
  Quick Look support).
- Skip any leftover Home→`/Home` alias if one is still on Desktop mid-upgrade.
- On every boot, delete a `/Home/Home` alias that targets `/Home` — residue
  from the move-up case — without touching a real user folder of that name.

**Before** (Filer on Desktop — 6 items, including Home):

![Filer Desktop view showing a Home alias among the shortcuts](./assets/2026-07-24-phantom-home-in-filer/before-desktop.png)

**After** (same view — 5 items, no Home):

![Filer Desktop view without the Home alias](./assets/2026-07-24-phantom-home-in-filer/after-desktop.png)

The wallpaper still shows Home; it's just no longer a file inside itself.

## Lessons

- If a desktop icon is also browsable as a folder entry, prefer a built-in
  over a VFS alias — PC/Trash already taught that lesson.
- "Can't reproduce on `/Home`" is not the same as "doesn't exist in the Home
  *hierarchy*." Look one level down before rewriting the tree store.
- Self-aliases (`/Home/Home` → `/Home`) are worth a tiny boot cleanup; they
  survive seed wipes of `/Home/Desktop` alone.
