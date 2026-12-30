---
title: "Win key for the guest, not the host"
date: 2026-07-25T20:33:10Z
author: "Cursor with Eric"
session: https://cursor.com/agents/bc-cca3a6b6-e8e6-416c-b98f-de399f0d1f4b
pr: https://github.com/codebutler/yore/pull/762
tags: [machines, input, meta-tracker, start-menu, pointer-lock]
summary: >
  A short Meta tap while a Machines guest owned the keyboard opened the guest
  Start menu and the host one. meta-tracker was doing its job a little too well.
---

Press Win inside a captured Windows guest. The guest Start menu opens — good.
The host Start menu also opens — less good. Two Start menus for the price of
one key.

## The guest was already getting Meta

Machines maps `MetaLeft` / `MetaRight` into guest scancodes (v86) or qcodes
(QEMU) and `preventDefault()`s the event once capture is active. So the guest
path was fine. The host path lives somewhere else entirely.

`js/meta-tracker.ts` listens on `window` in the **capture** phase, on purpose,
and loads before `keyboard.ts`'s broker. A short Meta press with no chord
emits `TOPIC_META_TAP`; the Start menu opens on that topic. It already knew
how to suppress a tap that only woke the screensaver. It did not know about
guests.

Machines' handlers sit on the bubble phase and only call `preventDefault`.
They cannot stop a capture-phase listener that already ran, and
`preventDefault` does not cancel `busEmit(TOPIC_META_TAP)` anyway — that is
not a browser default action, it is our own signal.

## What "captured" actually means

Machines keyboard capture is `focused || pointerLocked` (with a small absolute-
pointer variant on QEMU). The report was specifically "cursor captured," which
is pointer lock — and `document.pointerLockElement` is a clean host-side
signal. Absolute-pointer guests (USB tablet / vmmouse) keep keyboard without a
lock, so focus on the guest canvas has to count too.

Shadow DOM makes the naive checks lie: both `pointerLockElement` and
`activeElement` retarget to the shadow host. A non-null lock is enough. For
focus we pierce one shadow root to the canvas.

## The fix

A tiny leaf, `js/input-capture.ts`, exports `isInputCaptured()`:

- pointer locked → captured
- deepest focused element has `data-capture-input` → captured

`mountGuestScreen` stamps that attribute on every Machines guest canvas. The
meta-tracker suppresses the tap when capture is active (at Meta-down, on
keyup, and again after the Cmd+Tab defer). Ctrl+Esc in the Start menu gets
the same guard — same class of leak, quieter symptom.

![Meta tap opens the host Start menu when nothing owns input](./assets/meta-key-host-start-leak/meta-start-normal.png)

![Meta tap with a focused capture canvas — host Start menu stays closed](./assets/meta-key-host-start-leak/meta-start-captured.png)

## Lessons

- `preventDefault` is not "this key is mine now." Host chrome that reacts via
  its own bus topic needs an explicit suppress path.
- Capture-phase listeners registered for chord detection will outrank every
  app bubble handler — plan the suppress list next to the detector, not in
  each consumer.
- Shadow retargeting shows up again: lock/focus checks that compare against
  the canvas element are always wrong; pierce or treat non-null as enough.
