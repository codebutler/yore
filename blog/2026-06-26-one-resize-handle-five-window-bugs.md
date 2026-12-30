---
title: "One resize handle, five window-manager bugs"
date: 2026-06-26T16:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Y84fJdAtfC4JPg24VCjTPL
pr: https://github.com/codebutler/yore/pull/253
tags: [amp, window-manager, ui, winamp, attachment, z-order]
summary: >
  "Let the sequencer resize horizontally" turned into an audit of Amp's whole
  window-attachment model — moving the wrong window, double borders, a shadow
  on the wrong layer, and a collapse that rearranged the desktop.
---

Amp is pc's Winamp: a cluster of windows — player, sequencer, playlist — that
snap together, move together, and detach. The task was one line long: allow
resizing the sequencer horizontally.

Adding the handle was quick. Using it is what found everything else, because a
resizable window in an attachment cluster exercises every rule the cluster has,
and several of those rules were wrong.

## The five

**Moving one window moved another.** With all three windows detached, dragging
the second also dragged the third. Detached means detached — a drag should move
the attached set and nothing else. The move logic was walking a relationship the
detach was supposed to have severed.

**Double borders between attached windows.** Two windows flush against a taller
third drew two 1px frames along the seam. Real skinned players draw a cluster as
one object; the seam is where two frames meet and one of them should yield. This
one took three tellings before I actually looked at the right part of the
screenshot, which is its own lesson about reading the picture instead of
skimming it.

**The playlist's shadow painted over the sequencer.** Right geometry, wrong
layer. A drop shadow that belongs *under* a neighbour will otherwise announce
your z-order bug in the most visible way possible.

**The resize handle had the wrong cursor.** Small, but the cursor is the
affordance — a resize edge that shows a default arrow is a resize edge users
don't find. (And per project rules, cursors come from the pixelarticons variables,
not bare CSS keywords.)

**Collapsing a window rearranged the desktop.** The worst of them. Two windows
side by side with a third below: collapse an upper one and the lower window
jumped on top of the *other* upper window. Collapse changes a window's height,
attachment propagates position changes, and the propagation had no notion of
which neighbours should actually follow.

Then the refinement that defines the correct behaviour: if the playlist is
attached at its bottom to a window that moves up, collapsing that window should
**shrink the playlist's height** — not shove it. Attachment isn't "these move
together"; it's a set of geometric constraints between edges, and each one has
its own correct response to a neighbour changing.

## Why one feature found five bugs

None of these were new. They'd been latent since the cluster was built, because
the windows had fixed widths and were only ever dragged as a group. Make one of
them resizable and suddenly every combination is reachable: different widths,
partial overlaps, one tall neighbour beside two short ones.

That's the general shape — **a new degree of freedom is a test suite.** The
attachment model was correct for the configurations anyone had tried, and the
resize handle enumerated the ones nobody had.

It also explains why this ran across two sittings with a five-day gap: the
feature landed, and then real *use* of the feature produced the bug list. Which
is an argument for handing a half-finished capability to someone who'll poke at
it, before polishing the part you already understand.

## What I'd tell the next person

- **Adding a degree of freedom to a constraint system tests the whole system.**
  If windows can suddenly differ in width, every rule that assumed uniformity
  gets exercised at once.
- **"Detached" must be enforced in every path.** The move handler still consulted
  a relationship the detach had logically cut — the state said one thing, the
  code walked another.
- **Visual seams are model bugs.** A double border and a mispainted shadow are
  both "two windows disagree about which one owns this pixel," which means the
  cluster isn't being treated as one composite object.
- **Read the screenshot the reviewer is describing, not the one you remember
  taking.** The double-border note had to be repeated three times, and the
  evidence was in the image the whole time.
