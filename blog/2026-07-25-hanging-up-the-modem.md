---
title: "Hanging up the modem: connect toast instead of dial-up theater"
date: 2026-07-25T13:43:50Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f991a-3607-795b-93a9-ba71acfe672c
pr: https://github.com/codebutler/yore/pull/749
tags: [network, ux, notify, dial-up]
summary: >
  ensureOnline() no longer opens a Network window or plays V.34 handshake
  audio. A notifyProgress toast tracks the real WebRTC/relay probes, and the
  Status window stays on the tray where it belongs.
---

For a long time, going online on this desktop meant performing a little play.
An app called `ensureOnline()`, a Network window popped up with a pixel modem,
DTMF of *867-5309* played, then a real spandsp V.34 handshake screeched for
several seconds while the UI sat on "Dialing…" / "Connecting…" regardless of
how fast STUN actually answered. It was charming. It was also lying about the
work.

Today that theater is gone. Connecting is a toast. The probes are the timeline.

## What the delay actually was

Reading `runConnect()` made the pacing obvious: there were almost no hard-coded
"wait N ms for vibes" floors left. The wait *was* the audio. `dialTones()` and
`modemScreech()` rendered WASM modem buffers, started playback, and resolved to
buffer length — then the state machine `await sleep(thatLength)`. A 450 ms beat
of silence sat between the phases. The WebRTC probe ran in parallel, but the UI
refused to advance until the soundtrack finished. Mocknet short-circuited the
probes and still made you listen to the whole song.

So "remove the artificial delay" and "remove the nostalgic dial-up sounds" were
the same change. Delete the soundtrack and the delay disappears with it.

## Toast, not a window

The other half of the request: stop showing the Network window while connecting.
`notifyProgress` already existed for Linux's tool-load indicator — sticky toast,
live `<progress>`, `update` / `done` / `dismiss`. That is the controlled toast
surface.

`ensureOnline()` now:

1. sets state to `connecting`
2. opens a Network toast with a Cancel action
3. runs WebRTC → relays with no audio waits
4. calls `done("Connected!")` or dismisses and offers Retry

The Status window is still there — tray click / Status… via
`openNetworkStatus()` — for stats, manual Connect, and Disconnect. App-driven
dials never mount it.

![Before: the Network dial-up modal centered on the desktop, status Dialing…](./assets/hanging-up-the-modem/before-dialup-modal.png)

![After: a bottom-right Network toast showing Checking WebRTC… with a Cancel button — no Network window](./assets/hanging-up-the-modem/after-connect-toast.png)

![After success: Connected! toast above the taskbar](./assets/hanging-up-the-modem/after-connected-toast.png)

![Status window still available from the tray, showing peers/rooms/relays](./assets/hanging-up-the-modem/status-window.png)

## What we deleted

Once nothing imported the modem path, the whole stack could leave:

- `js/network/sounds.ts`
- `js/network/modem-worker.ts`
- `vendor/spandsp-modem/` (the WASM V.34 renderer from issue #104)

A relay-probe hold that waited up to 1.5 s after the first socket opened — only
so the old modal could animate `2/4`, `3/4` — went with it. First OPEN wins.

`notifyProgress` grew optional `actions` (Cancel on the connect toast) and
`done()` now strips those buttons so "Connected!" doesn't keep a dead Cancel.

## Lessons

- **If the UI is waiting on audio duration, the audio *is* the artificial
  delay.** Measuring buffer length and sleeping that long is still a fake
  schedule when the real work already finished.
- **Reuse the toast you already have.** `notifyProgress` was built for Linux
  downloads; Network connect is the same shape (sticky + bar + terminal state).
- **Keep the Status window for humans, not for apps.** Auto-opening a utility
  window on every `ensureOnline()` steals focus; a toast reports progress
  without becoming another thing to dismiss.

The modem glyph stays on the tray. The screech does not.
