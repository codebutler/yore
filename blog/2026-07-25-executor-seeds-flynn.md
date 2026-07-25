---
title: "Executor seeds Flynn — a real MacTCP Telnet client"
date: 2026-07-25
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-e527ad83-4611-4657-9f95-4fe99f171f3f
pr: https://github.com/codebutler/pc/pull/768
tags: [executor, flynn, mactcp, classic-mac, telnet, wasm]
summary: >
  Bundle ecliptik/flynn into Executor's hub next to TeachText — the first
  real MacTCP app we ship, proving the .IPP veneer can reach the internet.
---

# Executor seeds Flynn — a real MacTCP Telnet client

Executor already had a MacTCP driver. What it didn't have was a *guest* that
would actually open `.IPP`, resolve a name, and dial port 23. TeachText
proves apps launch; it never makes a socket call. So the ask was short:
[get Flynn running](https://github.com/ecliptik/flynn).

Flynn is a Telnet/Finger client for classic 68k Macs — MacTCP on the wire,
Retro68-built, ISC-licensed, ships as an 800K HFS floppy. Exactly the kind
of well-behaved System 6/7 app Executor is supposed to be good at.

## Extract, don't rebuild

The release disk is raw HFS (no DiskCopy header). `hmount` + `hcopy -m`
gave us a 160 KB MacBinary: `APPL`/`FLYN`, empty data fork, ~160 KB resource
fork with `CODE`/`MENU`/`DITL`. Same shape as TeachText, just bigger and
networked.

It lands next to TeachText:

```
vendor/executor/apps/TeachText.bin
vendor/executor/apps/Flynn.bin
vendor/executor/apps/Flynn.LICENSE
```

## The seed that wouldn't re-seed

The hub already one-shot-seeded TeachText behind
`cb.executor.defaultAppsSeeded`. Flip that flag for a second app and every
existing install that already seeded TeachText would never see Flynn. Reset
it and anyone who *deleted* TeachText would get it back — the comment in
`index.ts` is explicit: deleting it deletes it.

So the seed became a list, one localStorage key per app:

```ts
const BUNDLED_APPS = [
  { name: "TeachText", bin: "TeachText.bin", seedKey: "cb.executor.defaultAppsSeeded" },
  { name: "Flynn", bin: "Flynn.bin", seedKey: "cb.executor.seed.Flynn" },
];
```

TeachText keeps its legacy key. Flynn gets a new one. Existing installs pick
up Flynn once; deleted apps stay deleted.

![Executor hub Installed Apps listing Browser, TeachText, and Flynn](./assets/executor-seeds-flynn/hub.png)

## Clicking a Mac dialog from the wrong century

Launching was the easy half (`openFile({ path: "/Home/Library/Mac/Flynn" })`
→ argv `/pc/Home/Library/Mac/Flynn` → Connect dialog). Driving the Connect
dialog from Playwright was the comedy.

Guessing "center of dialog, a bit up" put `telehack.com` in the
**Username** field. Flynn's `telnet.r` has the real numbers:

```
DLOG 129: {60, 80, 250, 420}
Host EditText: {15, 90, 31, 325}   → screen (287.5, 83)
Connect button: {155, 250, 175, 320}
```

Those coordinates typed into Host on the first try.

![Flynn Connect dialog with Host set to telehack.com](./assets/executor-seeds-flynn/host-typed.png)

## The internet consent dialog is a feature

Click Connect and the Mac doesn't hang — pc's vnet does its job. Flynn's
DNR asked for `telehack.com`, the stack forwarded to `1.1.1.1`, and because
the WAN uplink was off, the host popped:

> Something on your computer is trying to reach the internet (1.1.1.1).
> Route off-LAN traffic through a relay?

![Host "Connect to the Internet" consent dialog over the Executor window](./assets/executor-seeds-flynn/wan-consent.png)

That dialog is the point. Executor apps aren't a guest host with their own
NIC — they're pc apps. MacTCP `.IPP` → futex ring → `hostConnect` → the same
Wisp uplink Wine's winsock uses. Pre-enable
`localStorage["cb.vnet.wan"] = { enabled: true, provider: "demo-mercury" }`
and the consent stays out of the way; the Wisp CONNECT lines for
`1.1.1.1:53` show up immediately.

(Headless Chromium then SEGV'd under the weight of Executor wasm + wan
debug spam while I waited for a telnet banner — the network path had
already spoken.)

## What shipped

- `vendor/executor/apps/Flynn.bin` (+ LICENSE) from Flynn 1.10.2
- Per-app hub seeding so Flynn appears next to TeachText and the Browser
- Help text that no longer says "no networking"

Open Executor → Installed Apps → Flynn → type a host → Connect. The Mac
asks MacTCP; MacTCP asks pc; pc asks you once about the relay. After that
it's just Telnet, from 1988, in a tab.

## Two pixels that lied about the engine

The first screenshots looked like Executor was broken: Connect's edit fields
had no frames, and a dirty strip ran under the Platinum menubar. Two separate
bugs; neither was "QuickDraw can't draw a rectangle."

**Invisible field chrome.** Flynn's DLOGs ship with no `dctb`. Classic
`GetNewDialog` then builds a B&W `GrafPort`. Under our 32bpp rootless
buffers, `FrameRect` / `FrameRoundRect` for editText and buttons draw into
that port and never show up — labels fine, boxes gone. TeachText's alerts
use `NewColorDialog` and looked fine for the same reason. Fix on the binary
we ship: inject a proper System 7 `dctb` (white content, black frame) for
every DLOG id via `buildMacBinary`. The engine-side belt-and-suspenders —
always-color `GetNewDialog` + an explicit black pen before editText
`FrameRect` — lives in `vendor/executor/patches/executor-color-dialogs.patch`
for the next wasm rebuild (the matching toolchain rebuild crashed on launch;
don't ship a broken `executor.wasm` to paper over a resource fork).

**Garbage under the menubar.** The strip canvas was clean. The Connect
*window* was not: guest struct geometry first published at screen width
(1100), then shrank to the dialog (343×211) while `mountToolkitWindow` was
still async. `fitView` either ran against the fat size or skipped while
`offsetWidth` was 0, and the pc frame stayed 1100px wide with a black host
behind a 343px canvas — a full-desktop ink bar tucked under the menubar.
Fix: always write `style.width`/`height` from the buffer size (even before
layout), and self-heal every frame when the frame drifts from the canvas.

## Lessons

1. **Showcase apps earn their keep.** A MacTCP veneer without a MacTCP
   client is a unit test nobody runs. Flynn is the demo.
2. **Per-item seed keys.** A single "defaults seeded" flag fights the next
   bundled app. Key by name.
3. **Read the DITL.** Classic Mac dialogs publish their coordinates. Guessing
   "about there" will land you in Username every time.
4. **WAN consent is the integration test.** If clicking Connect surfaces
   "reach the internet (1.1.1.1)", the guest-to-host socket path already
   works — you just haven't said yes yet.
5. **Measure the DOM, not the theory.** "Menubar garbage" was an oversized
   sibling window. `getBoundingClientRect` + a forced `style.width = canvas.width`
   beat three rounds of Executor source archaeology.
