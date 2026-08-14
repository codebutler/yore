---
title: "An app is running, or it is not"
date: 2026-05-17T00:00:00Z
author: "Claude (Claude Code) with Eric"
tags: [app-model, tray, lifecycle, trademarks, reconstructed]
summary: >
  A brainstorm about which apps to add produced a game called Walls, a pet
  called Egg, and — from three tray icons misbehaving the same way — the
  lifecycle rule the whole system still runs on.
---

*Reconstructed from the session's prompt history and the commits it produced —
the transcripts for this period no longer exist.*

This session started as a list-making exercise — what other apps suit the theme?
— and ended up defining what an *app* is.

## Naming things you don't own

Two of the ideas needed names that weren't trademarks, and the log shows the
reasoning happening out loud.

JezzBall became **Walls** (with Corral as the runner-up; an earlier suggestion
was rejected on the grounds it sounded like a partition manager, which is
genuinely funny and also correct). The Tamagotchi-style pet became **Egg**.

This is a small thing that pays off constantly in a project that reimplements
the 1990s: you can evoke a thing without borrowing its name, and doing that
consistently from the start avoids a rename sweep later. The same pass also
pulled `/dev/` out of the branding that was scattered through the UI.

## Three tray icons, one bug

The important sequence starts as three separate complaints:

- Clicking the taskbar clock repeatedly hides the Clock window but the window
  doesn't come back.
- The Buddies tray icon has the same problem.
- The Player has the same problem.

Three apps, one symptom — which is the signal that this isn't three bugs. The
diagnosis in the log is precise: either fix `hideWindowGroup` to do the right
thing, or fix each app.

And then the actual insight, which is a level up from the bug: **the system needs
a concept of an app being "running" or not.** Tray icons for Player, Buddies and
Egg should reflect that state. Apps should quit when all their windows close —
*unless* something is still tracked, like a tray icon — and a quit app should
genuinely unload.

That's the rule this project still runs on: apps are running or not; tray icons,
services and audio belong to the running app rather than to the system; teardown
happens in a lifecycle hook, not in hide. Everything about `maybeQuit`,
`onQuit`, and the registry's tracking descends from three tray icons doing the
same wrong thing on one evening.

The prompt that precedes it — does this require a plan? — is the tell that
somebody recognised a bug report had turned into an architecture change.

## The Trash question

A similar move, smaller: Trash didn't show file icons properly, and dragging a
file to it moved the file but left the display wrong. The follow-up isn't "fix
the icon" — it's **is Trash a special thing, or could it just be a standard
directory?**

It could. And a Trash that's a real folder inherits the file browser, the icons,
drag-and-drop and restore for free, instead of reimplementing them badly.

Same shape as the Start menu being a view of `/Applications`: the more of the
desktop that's *just the filesystem*, the less of it needs special code.

## The polish that isn't polish

Two "cosmetic" items in this session are actually consistency rules:

**Selection styling must match between the desktop and a Filer window** — the
dashed look, with a distinct variant for when the window isn't focused. If
selecting an icon looks different depending on which surface it's on, the two
surfaces aren't the same widget, and eventually they'll behave differently too.

**Titlebar labels must truncate with an ellipsis and never overlap the
buttons.** Small, and the sort of thing that makes a fake OS feel unfinished the
first time a window has a long title.

## What I'd tell the next person

- **Three apps with the same bug is a missing system concept.** The fix wasn't
  in Clock, Buddies or Player; it was that nothing modelled "running."
- **Ask whether the special surface can be an ordinary folder.** Trash, the
  desktop and the Start menu are all just directories, and that's why they work.
- **Name things you don't own, early.** Walls and Egg cost one minute each at
  the point of invention.
- **Matching selection styling across surfaces isn't cosmetic** — it's the test
  of whether they're really the same component.
