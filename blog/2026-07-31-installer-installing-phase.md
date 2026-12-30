---
title: "100% downloaded is not done installing"
date: 2026-07-31T03:01:19Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-86170eb4-d968-4233-8184-705ad9207bae
pr: https://github.com/codebutler/yore/pull/818
tags: [installer, packages, ux, progress]
summary: >
  Disc Setup sat at a full progress bar after the download finished while
  sha256 verify and the VFS write still ran. Split Downloading from an
  indeterminate Installing phase so the stall reads as work.
---

A half-gig BoxedWine Wine FS install looked finished long before it was.
The Setup wizard's bar hit `527.5 MB / 527.5 MB` / `100%`, the Cancel
button stayed live, and then… nothing moved for a while. The heading
already said **Installing**, which made the freeze feel like a hang
rather than a second phase of work.

It wasn't hung. `runInstall` is fetch → verify → write → mount. Only the
fetch reported progress. Streaming sha256 of a ~500 MB blob (off-thread,
thankfully) plus the IndexedDB write can take tens of seconds with the
UI pinned at a full chunky bar.

## The cheap fix

Don't invent fake verify percentages for the first cut — the user asked
for an installing mode, and an indeterminate hatch is honest when we
don't have a good fraction.

1. While the stream runs, the page now says **Downloading** with the
   determinate byte bar (same NSIS chunky blocks as before).
2. When `downloadStream` returns, `ui.beginInstalling()` flips the
   heading to **Installing** / **Updating**, clears the MB / `%` stats,
   and drops `value` off the `<progress>` so the base sheet's marching
   hatch takes over.

![Download complete — determinate bar at 100%](./assets/installer-installing-phase/download-100.png)

![Installing phase — indeterminate marching hatch](./assets/installer-installing-phase/installing.png)

`files`-kind packages get the same flip on the **last** file only, so
mid-manifest downloads can still resume a determinate bar afterward.

## One CSS footgun

The chunky Setup bar adopts a micro-sheet that paints
`::-webkit-progress-bar` with a flat `--bg-input` track. That rule won
over the indeterminate hatch, so a "working" bar would have looked blank.
Scoping the track fill to `progress.yore-chunky[value]` leaves the
no-`value` hatch alone.

## What we didn't do

`verifyBlob` already accepts `onProgress`. Wiring a real **Verifying…**
determinate bar is the nicer next step — the worker already posts
slice progress. This change only stops the 100%-looks-dead moment; it
doesn't pretend we know how far through the checksum we are.
