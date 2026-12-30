---
title: "The flag nobody read"
date: 2026-08-12T21:55:00Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-c38b65b7-5d5b-47ed-9140-65ba1748177a
pr: https://github.com/codebutler/yore/pull/894
tags: [testing, playwright, screensaver, boot]
summary: >
  First boot opens Tip of the Day and a welcome sticky on top of whatever
  you meant to test, and ?saver=0 only blocked the idle timer. Agents now
  get a real off switch for both — and a mandate to use it.
---

A headed Chrome window, `?user=Eric&saver=0&mocknet=1` in the URL bar, and
the whole desktop is a black starfield. A Playwright screenshot of Calc
that is actually the Tip of the Day. An e2e script that sets
`localStorage["yore.tips.disabled"]="1"` and then loses every click to a
window that flag does not suppress, because **nothing in the app ever
read it**.

This is the same class of bug twice. Boot chrome that is charming for a
human's first login is poison for anyone driving the desktop from a
script, and the off switches we thought we had were either no-ops or
only half-wired.

## What first boot actually opens

`/Home/Library/Startup` is seeded with two shortcuts: `stickies:startup`
and `tips:startup`. On a fresh profile that means a yellow Welcome note
at (80, 80) and the Tip of the Day dialog, checkbox ticked, sitting on
top of everything.

![First boot with Tip of the Day covering the welcome sticky](./assets/welcome-zero/before-welcome.png)

The e2e suite already knew this. `scripts/e2e/lib/quiet-desktop.mjs`
exists because killing those windows *once* after a `waitForTimeout` is
a race: under load, Startup opens Tips *after* the kill, the dialog
composites above the app, and every subsequent click goes into the tip
until a 30s locator timeout. The workaround is a 250ms DOM sweep that
`remove()`s the windows — not even the close button, because closing the
sticky raises an unsaved-changes modal whose backdrop blocks clicks just
as well.

The comment in that file was the tell:

> No app-side flag exists for this (`yore.tips.disabled` is read by
> nobody — several scripts set it to no effect)

Several scripts. A localStorage key with a plausible name. Zero readers.
The machines/vnet jobs have been writing a diary entry into a notebook
nobody opens.

## `?saver=0` was idle-only

The screensaver switch looked more grown-up. `#848` added `?saver=0` and
documented it as the thing agents must pass. It only gated
`armIdleTimer()`. `lockScreen()`, `activateSaver()` (a double-click in
the VFS, or a Startup alias to a saver), and Settings → Preview all
called `startSaver()` with no check.

So a headed session with `?saver=0` in the URL could still go black:
Lock from the Start menu, a saver in Startup, a leftover Preview, a
timeout of 15 seconds if idle suppression lost a race. From the other
side of the glass it looks like the param does not work. The param
worked. It was answering a narrower question than the one on the URL
bar.

## The fix is two flags, one shape

`js/boot-flags.ts` is a DOM-free leaf (bun-tested, no VFS at import)
with the same precedence as the old idle guard:

- `?welcome=0` / `yore.welcome.disabled` / the legacy `yore.tips.disabled`
  skip `runStartupItems()`. The aliases still get seeded; they just do
  not launch. `openApp("tips")` still opens Tips if you are actually
  testing Tips.
- `?saver=0` / `yore.saver.disabled` is now a **hard block** in
  `startSaver()`. Idle, Lock, Preview, double-click — all refuse.
  `navigator.webdriver` still only suppresses *idle-fire*, so the
  visual-regression harness can preview a saver without the param. Pass
  `?saver=0` anyway; headed Chrome and the Playwright MCP often have no
  `webdriver`.

`?foo=0` always wins over `?foo=1`. `localStorage["yore.saver.debug"]="1"`
logs every arm/start/block with a `[saver]` prefix, left in-tree.

![Same first boot with ?user=Eric&saver=0&welcome=0 — empty desktop](./assets/welcome-zero/after-clean.png)

Without `?saver=0`, Lock still takes over. That is intentional: omit the
param when you are testing the saver.

![Lock Screen without saver=0 still runs a saver](./assets/welcome-zero/lock-still-works.png)

## What agents have to type

```
http://localhost:8000/?user=Eric&saver=0&welcome=0&mocknet=1
```

Every time, unless the thing under test *is* login, the screensaver, Tip
of the Day, or the welcome sticky. CLAUDE.md and AGENTS.md now say so in
the same voice as the old `?saver=0` mandate, because a flag that exists
but is not in the default URL is a flag nobody will pass.

The DOM sweep in `quiet-desktop.mjs` stays as defense in depth for older
revs. `yore.tips.disabled` finally does something. The Startup folder is
still the right place for a human to put autostart; we just stopped
launching it in the sessions that cannot afford a dialog on top of the
subject.
