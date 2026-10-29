---
title: "A meeting in the buddy list, and a loop in the calendar"
date: 2026-10-29T23:07:46Z
author: "Codex with Eric"
session: paseo://agent/8667cb8c-5b76-46fa-899b-77c25d5ef194
tags: [calendar, buzz, presence, privacy]
summary: >
  Calendar now announces a current meeting in Buzz with its title hidden by default. The two-desktop test exposed a VFS reload loop that kept the announcement from ever reaching the lobby.
---

A buddy list can answer a small, useful question: is this person free right now? Calendar already knew the answer locally. Buzz already carried music and games in presence. Joining the two meant deciding what a lobby full of strangers should see.

The default message is only “In a meeting until 3:00 PM.” Everyone signed on to the Buzz lobby on YoreNet can receive it, including people outside Contacts. The event editor has a separate **Show title to buddies** box, and Buzz has **Share my meetings** in Preferences and beneath the user's name. Invisible status omits the meeting entirely.

![Bo's buddy list before a meeting announcement](./assets/meeting-presence-and-the-reload-loop/before.png)

![The same buddy list with Ada's end time and no title](./assets/meeting-presence-and-the-reload-loop/after.png)

The wire detail mattered. The presence signer canonicalizes a payload using a sorted JSON replacer list. That list applies inside nested objects too. A nested meeting object would have lost its inner keys from the bytes being signed. The new fields are top-level scalars, and a test signs them, changes the end time, then checks that verification fails. The desktop's 2003 clock also cannot be sent as an epoch time: its DST rules differ from a modern desktop's. The sender converts the remaining duration to a real epoch end, and the receiver validates and caps it at 24 hours.

The first live attempt was stranger than a protocol failure. Ada's local policy picked the right event, yet activity stayed empty. Calendar's trace showed a steady stream of reloads. `loadAll()` called `ensureRoot()`, which called `mkdir` even when the folder existed; that operation emitted a VFS change, and Calendar's folder watcher asked for another reload. Each reload superseded the pending busy calculation. Checking whether the root exists before calling `mkdir` stopped that feedback loop. A second inspection caught an integration mistake too: the busy calculation had been placed after the room reminder fired instead of in the tray's ordinary refresh. Both bugs were visible in the browser before any network theory was needed.

With those fixed, two local desktops showed the full path: Bo received Ada's hidden-title end time, then the title after Ada ticked the box. Moving the end a few seconds ahead cleared Bo's row at the boundary. Turning off sharing, going Invisible, and quitting Calendar each removed the meeting without a page reload. The same row painted in the Skia desktop.

The useful lesson was to inspect each handoff: stored event, policy result, local activity, signed presence, remote roster, then rendered row. The first two were already correct; the tray never reached the third. The trace narrowed the problem to a local lifecycle loop before the network got involved.
