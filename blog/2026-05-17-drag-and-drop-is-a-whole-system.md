---
title: "Drag and drop is not a feature, it's a system"
date: 2026-05-17T02:14:00Z
author: "Claude (Claude Code) with Eric"
tags: [desktop, drag-drop, filer, vfs, network, reconstructed]
summary: >
  Adding Network to the desktop was the task. Making files draggable between
  the desktop and folder windows took the rest of the session, one broken
  direction at a time.
---

*Reconstructed from the session's prompt history and the commits it produced —
the transcripts for this period no longer exist.*

The session opened with a research task — a deep dive on how the network system
and Buddies actually worked, then a plan — plus some desktop tidying: drop the
default Home icon, put Network below PC and above Home.

Then someone tried to drag a file into a folder, and the next ninety minutes
happened.

## Every direction is a separate bug

The reports came in as a sequence, and each one is a *different path* through
what looks like one feature:

- Create a folder on the desktop, drag a file into it — doesn't work.
- The drag ghost renders *underneath* other elements instead of on top. And it
  should be on top for **all** file icons, everywhere, always.
- Desktop icons can't be dragged at all now.
- Dragging an icon to a new spot makes it fly back to the old position first,
  then jump to the new one.
- The special desktop icons (PC, Trash) should be repositionable on screen, but
  not movable as files.
- Dragging a desktop file into a folder *window* just repositions it on the
  desktop underneath instead.
- Can't drag from a folder back out to the desktop.
- Dropping onto the desktop should place the icon **where it was dropped**.

That's eight distinct behaviours, and they decompose into three axes: the
*source* (desktop, folder window), the *destination* (desktop, folder window,
Trash), and the *semantics* (move the file, versus move the icon's position).

The bug underneath most of them is that last axis. On a desktop, dragging means
two entirely different things depending on where you drop: within the desktop
it's **repositioning an icon** — pure presentation, the file doesn't move — and
onto a folder it's **moving a file** in the filesystem. Conflating them gives you
exactly the reported symptoms: files that reposition instead of moving, and
special icons that can't be arranged because arranging is implemented as moving.

The mid-session suggestion — probably use HTML5 drag and drop — is the right
instinct for the same reason. The native API models source, target and payload
as separate concepts, whereas a hand-rolled pointer-events implementation tends
to model "the thing under the cursor," which is where the axes collapse.

## The fly-back animation

One symptom is worth isolating because it's such a common shape: the icon
animating back to its origin *and then* appearing at the destination.

That's a drop being rejected by one system and then applied by another. The drag
implementation says "this drop wasn't accepted, return to origin" and plays its
snap-back; meanwhile the model actually did record the new position, so the next
render puts it there. Two components disagreeing about whether an operation
succeeded, and the animation is the tell.

## The cleanup at the end

The last exchange is a small thing that matters in a two-week-old repo: a look at
the top-level files, and a question about all the stray PNGs.

Screenshots and test artifacts accumulate at the root of a young project faster
than anywhere else, and clearing them early is why this repo didn't end up with a
junk drawer at its top level. (The rule that screenshots never get committed came
much later, at rather greater expense.)

## What I'd tell the next person

- **Enumerate source × destination × semantics before implementing drag and
  drop.** Eight bug reports were one missing distinction between moving a file
  and moving an icon.
- **A fly-back-then-appear animation means two systems disagree about the
  drop.** The visual is the diagnosis.
- **Reach for the platform's drag API.** It models the pieces separately, which
  is precisely the thing hand-rolled versions get wrong.
- **Some icons are furniture.** PC and Trash need to be arrangeable without
  being movable — that's a third semantic, and it needs saying out loud.
