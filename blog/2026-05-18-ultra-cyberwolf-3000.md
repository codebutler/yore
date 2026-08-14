---
title: "ULTRA-CYBERWOLF-3000 is too long: generating computer names"
date: 2026-05-18T00:00:00Z
author: "Claude (Claude Code) with Eric"
tags: [identity, naming, sharing, privacy, reconstructed]
summary: >
  Adding a re-roll button for the computer's name turned into a small design
  problem with real constraints — collision probability, privacy, and the fact
  that a hostname is not a person.
---

*Reconstructed from the session's prompt history and the commits it produced —
the transcripts for this period no longer exist.*

Every machine on this system's peer-to-peer network has a name — the thing other
people see in Neighbors, in file sharing, in the chat roster. The task was small:
put a button in the sharing settings to generate a new random one, with a
reload icon.

The generator behind it turned out to need actual rules.

## A hostname is not a person

First correction: the generator **should not pick a random person's name**, and
it should be **distinct from screen-name generation**.

Those are two different namespaces doing two different jobs. A screen name is
you — it should be person-shaped, because that's what shows up in a chat window.
A computer name is a *machine on a network*, and machine names have their own
aesthetic: all-caps, hyphenated, faintly industrial. `KITCHEN-PC`. `BASEMENT-01`.
Naming your computer "Michael" is a category error, and it also makes the roster
ambiguous — is that a person or a device?

So: **always all-caps**, and **never a single word**. Single-word hostnames
collide constantly and read as a first name.

## Collisions are the actual requirement

The stated goal was that the same name shouldn't plausibly be generated twice.

That's a real constraint with a computable answer, and it's the difference
between a word list and a design. Two words from a list of a hundred each gives
ten thousand combinations — fine for a demo, and birthday-paradox collisions
start appearing among a few dozen users. Add a third component and it's millions.

Hence the exploration of what a three-part name looks like, which produced the
line that names this post: **ULTRA-CYBERWOLF-3000** — and the verdict that it's
too long.

Which is the genuine tension. Collision resistance wants more entropy; usability
wants a name that fits in a taskbar, a settings field and a roster row without
truncating. Anyone who's seen a real network browser full of
`DESKTOP-QK4N9P2` knows where the unusable end lies — that name has plenty of
entropy and communicates nothing.

The landing zone is two memorable parts plus a short numeric suffix: enough
entropy to make collisions unlikely at this system's scale, short enough to read,
and shaped like something a person might actually have typed in 1998.

## Why this is worth a post

It's a ten-line function. But it sits at the intersection of three things this
project cares about:

**Privacy.** Names generated here are broadcast to a public peer network. A
generator that reached for real personal names — or worse, something derived from
the actual machine — would leak by default. The same session that set this rule
is a few hours after the decision to broadcast `CB` rather than the full project
name for exactly the same reason.

**Period accuracy.** All-caps hyphenated hostnames are what the era looked like.
The aesthetic constraint and the technical one agree.

**Identity layering.** This system now has three distinct identifiers — a public
key (what actually identifies you), a screen name (what people read), and a
computer name (what the machine is called). Keeping their generators separate is
what stops them collapsing into one confused notion of "who is this."

## What I'd tell the next person

- **Machine names and human names are different namespaces.** Generating one
  from the other's word list produces a roster nobody can parse.
- **State the collision requirement, then count.** "Unlikely to repeat" is a
  number, and it decides how many components the name needs.
- **Entropy fights legibility.** `ULTRA-CYBERWOLF-3000` is memorable and too
  long; `DESKTOP-QK4N9P2` is unique and lifeless. The answer is in between and
  it's a judgement call.
- **Anything broadcast to a public network is a privacy decision**, including a
  default name.
