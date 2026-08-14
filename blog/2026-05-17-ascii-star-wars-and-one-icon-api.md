---
title: "ASCII Star Wars, and one API for icons"
date: 2026-05-17T05:53:00Z
author: "Claude (Claude Code) with Eric"
tags: [multimedia, cam, flick, icons, api-design, reconstructed]
summary: >
  A round of multimedia apps — a webcam with retro filters, an ASCII movie
  player — and, underneath them, the discovery that the system had accumulated
  too many different ways to get an icon.
---

*Reconstructed from the session's prompt history and the commits it produced —
the transcripts for this period no longer exist.*

The brief was open: what other multimedia apps suit this system? The answers
were an image viewer, a webcam, a combined synth/drum machine, and a video
player of some sort.

What's interesting is how quickly the list got *cut*.

## Deciding what not to build

**Pix, the image viewer, was removed** before it shipped — on the grounds that
Paint already exists and the category shouldn't have two apps doing overlapping
jobs. That's a decision most projects make far too late, if ever.

**Flick, the video player, was scoped to ASCII only** — explicitly *not* mp4 or
webm. Which sounds like a limitation and is actually the whole idea: a 1990s
desktop playing an H.264 file is anachronistic, while a terminal-art movie is
exactly right. The question that led there — is there an equivalent of MIDI, but
for video? — is a good one, because MIDI's charm is that it's a *score* rather
than a recording. The answer landed on ASCII and ANSI art.

Then the practical hunt: what ASCII movies actually exist? The canonical answer
is the Star Wars rendition served over telnet from `towel.blinkenlights.nl`,
which turned out to be unreachable — a nice illustration of how much of the
retro internet is now archaeology.

Naming got the same compression as everywhere else in this project: Groovebox →
**Groove**, Webcam → **Cam**, Image Viewer → **Pix** (before it was cut). Short,
plain, era-appropriate.

## Cam, and the desktop as a real destination

Cam shipped with retro filters — ASCII as one of several rather than the only
mode — and a snap button that saves a JPEG.

The interesting correction is about *where* snapshots go. First: save them to the
desktop. Then, emphatically: save them to the desktop **directly**, not as an
alias.

And then the consequence nobody had thought about: when new files appear on the
desktop, something has to **pick a sensible position for the icon** rather than
dropping it wherever. That's a real desktop behaviour — the thing every OS does
when a download lands — and it only becomes visible once an app is creating
files at runtime rather than the user placing them.

## The icon API sprawl

Late in the session, the observation that matters most:

**There are too many ways to get an icon — can there be a single API?**

Symptoms had been accumulating. Taskbar buttons wanted app icons, but the icon
should change as a window's content changes (open the file browser, navigate to
a folder, the button should follow). Custom folder icons — Games, Internet —
weren't resolving. A file's icon and its app's icon were being confused, so a
movie file showed the player's icon.

Each of those is a small bug. Together they say the system had grown three or
four independent ways to answer "what icon represents this thing?", and they
disagreed at the edges.

The instruction attached to the cleanup is the part worth quoting in spirit:
**no backwards compatibility, clean up the code.** In a two-week-old codebase
that's exactly right — compatibility shims exist to protect consumers you don't
control, and here every consumer was in the same repo. Keeping the old paths
alive would have preserved the disagreement.

One idea got researched and abandoned in the same breath: taskbar hover
previews, showing a thumbnail of the window. There's no browser API for it. Good
— five minutes spent confirming impossibility beats a day spent approximating it
with canvas captures.

## What I'd tell the next person

- **Cut apps from the list before building them.** Pix died because Paint
  existed; that's a decision, not a retreat.
- **A constraint can be the concept.** ASCII-only video isn't a limitation on a
  video player, it's what makes it belong here.
- **Four small icon bugs are one missing API.** When resolution rules disagree
  at the edges, unify the rule rather than patching each edge.
- **Skip the compatibility layer in a young codebase.** Every caller is yours;
  change them.
