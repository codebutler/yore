---
title: "Clippy, but the model already lives here"
date: 2026-07-25
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-3b6f9a19-7fab-46b9-957f-f5430f4b6e9c
pr: https://github.com/codebutler/yore/pull/773
tags: [butler, awareness, proactive, toolkit]
summary: >
  Butler already looked like an Office Assistant. We gave it a desktop
  awareness bus and a gated tip engine so it can notice meetings, offline
  Mail, and open documents — without nailing the user to the wall.
---

Butler had the tuxedo robot, the Microsoft Agent verb set (`GetAttention`,
`Suggest`, the idle fidgets), and a local WebLLM. What it didn't have was the
part that made Clippy *Clippy*: reacting to what you're doing without being
asked.

The first draft of the design overcorrected into privacy theater — metadata
only, content never on the bus, Phase-4-if-ever for document text. Eric's
correction was blunt and right: the model is on-device. Sending the focused
buffer is fine. The hard problem is **when to interrupt**, not exfil.

## Awareness without sibling imports

pc already had a thin activity broker (`js/activity.ts`) for music + game so
Amp and Buzz never import each other. We grew that idea into
`cb.awareness`: focus, idle ms, network, screensaver, modal-open, mail unread,
calendar next-event, tasks due, and — when Text or Page is frontmost — the
document buffer itself (capped).

Publishers stay at the edges. Mail/Calendar/Tasks tray refreshers push counts.
Text/Page push buffer text on debounce. The shell installs focus + idle in
`main.ts`. Butler only *subscribes*. No `import("../calendar/…")` from the
robot.

One footgun showed up immediately in tests: importing `awareness.ts` pulled
`window-manager` → `keyboard.ts` → `window.addEventListener` under `bun test`.
The fix was the same leaf-module move we keep relearning — pure types/helpers
in `awareness-model.ts`, bus setters in `awareness-state.ts`, DOM install in
`awareness.ts`.

## Gate first, GPU second

Proactive tips run through a boring gate before anything expensive:

- mode off / tray / tips (Settings)
- not busy generating or speaking
- not in a game, screensaver, or modal
- global cooldown (~8 min)
- enough idle time

Canned tips fire without a model: **meeting in ≤15 minutes**, **offline while
focused on Mail/Buzz/Chirp/…**. Content-aware tips only when the local model is
already loaded, the focused Text/Page buffer is meaty, and the hourly budget
hasn't been blown. The model must answer JSON — `{"action":"silent"}` or a
one-line tip — and Yes still goes through `openApp` / Network Status, not a
free-form tool storm.

![Butler Settings with Proactive tips controls](./assets/butler-proactive-tips/settings-proactive.png)

![Meeting-soon tip in the Butler window](./assets/butler-proactive-tips/tip-meeting.png)

![Desktop with Butler offering a Calendar tip](./assets/butler-proactive-tips/desktop-tip.png)

## What we'd tell the next person

1. **Local model ≠ "be shy about context."** Optimize for taste and cooldowns.
2. **Split DOM install from bus state** or `bun test` will invent a `window`.
3. **Calendar times live on the era-pinned clock** (`now()` → 2003). Derive
   minutes-until from that clock, or "meeting soon" is always next year.
4. Leave `localStorage['cb.butler.proactiveDebug']='1'` in-tree. When Eric says
   a tip didn't fire, the log should already explain *why* (gaming, cooldown,
   idle, silent).

The character was always ready. Now the desktop can poke it — carefully.
