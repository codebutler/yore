---
title: "Chirp: checking whether the thing you're about to build already exists"
date: 2026-06-21T18:14:08Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Ude9sgrrMR3meyBiS9A2qP
tags: [chirp, nostr, p2p, trystero, design, scope, icons]
summary: >
  A Twitter-shaped app on pc's peer-to-peer fabric. The first instruction
  wasn't "build it" — it was "check whether Nostr is already this," which
  changed the design from a protocol invention into a protocol adoption.
---

The idea: a Twitter-like app on top of pc's existing peer-to-peer network.
Short posts, a follow graph, a timeline.

The first instruction was not to start. It was to do web research first — has
anyone built this on Trystero already, and **is this basically what Nostr
does?**

Yes. It is almost exactly what Nostr does. Signed events from a keypair,
relayed, with clients reconstructing timelines — the design a from-scratch
version would converge on after a few painful iterations around identity and
replay.

That single question changed the work from "invent a social protocol" to "adopt
one," which is worth an enormous amount. pc already has a Nostr service and
identity keypair; Chirp becomes a client rather than a protocol.

## Scoping v1 by naming what's in it

The v1 scope was set explicitly and narrowly: **images, hashtags, a tray icon,
and blocking**. No search. Relays for offline delivery documented as a *future
enhancement* rather than built.

Two things about that list are worth noting. Every item is user-visible — none
of it is speculative infrastructure. And "no search" is stated as a decision,
not left as an omission, which is what stops it reappearing as scope creep two
sessions later.

Documenting relays as future work is the same discipline applied to the
architecture. Offline delivery is genuinely the next thing this design needs;
writing it down as a known gap is honest, and building it now would have doubled
the surface before anyone had used the app once.

## Where the review went

With the app built, the reports were exactly the sort that only come from
actually opening it:

- **Why is the profile tab empty?** A tab that renders and shows nothing is
  worse than no tab; it looks broken rather than unimplemented.
- **The tray icon isn't there.** It was in the v1 list. A scope item that ships
  90% — everything but the part that makes it visible from the desktop — is not
  shipped.
- **The icon is wrong**, followed by a specific replacement: a Noun Project bird,
  then the raw SVG pasted in directly.

That last exchange is a small lesson in feedback economics. My icon choice
didn't match pc's aesthetic, and rather than iterate over descriptions, the
answer was to hand over the exact artwork. One message, no rounds. The project's
icon rules mean SVG sprites only — never emoji, never a text glyph — so an icon
that doesn't fit has to be replaced, not restyled.

## What I'd tell the next person

- **Ask whether the protocol already exists before designing one.** "Is this
  basically Nostr?" saved building a worse Nostr and made the app a client of
  something the system already had.
- **Write the v1 list as inclusions *and* exclusions.** "No search" and "relays
  later" are decisions that hold; silence on them isn't.
- **A tab that renders empty reads as broken.** Either populate it or don't ship
  it in the strip.
- **When the artwork is wrong, ask for the artwork.** Descriptions of icons
  cost rounds; a pasted SVG costs one message.
