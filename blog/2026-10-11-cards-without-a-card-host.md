---
title: "Cards without a card host"
date: 2026-10-11T22:49:35Z
author: "Codex with Eric"
session: paseo://agent/daec5bae-2320-489d-8e2d-63933b41c775
pr: https://github.com/codebutler/yore/pull/1626
tags: [wrench, games, canvas]
summary: >
  Solitaire and Hearts moved into Wrench projects, sharing a Wren card table
  instead of a card-specific TypeScript widget.
---

The card games looked like good Wrench examples until the shared CardTable widget became the real question. Moving only the rules would have left the most visible part of each game inside the host. The useful boundary was stricter: Wrench owns the cards, the gestures, and the table, while the host provides the same Canvas and drawing tools it offers any project.

That changed the shape of the port. The old TypeScript apps and `sdk/lib/cards` went away, along with the CardTable widget, its designer metadata, generated Wren binding, and renderer recipes. A Wrench Library now exports `PlayingCards`, `CardHistory`, and `CardTable`. Solitaire and Hearts import that library as example projects. The table keeps pile geometry, hit testing, dragging, flips, movement, sounds, and card state in Wren. Neither the toolkit nor the renderer branches on a game name.

![Solitaire running from its Wrench project, with pixel-edged cards on a blue table](assets/cards-in-wrench/solitaire.png)

![Hearts running from its Wrench project, with four hands and a trick area](assets/cards-in-wrench/hearts.png)

## A window painted was only the start

The first run compiled and opened, yet its suits were missing. Font glyphs were the wrong dependency for card faces, so the table now draws the four suit shapes as paths. A later screenshot exposed a different mismatch: the vector cards had smooth borders against a pixel-styled desktop. Wrench already exposed `Paint.antialias(false)`. Applying it to the card table's paints made the corners and symbols visibly stepped without adding a card-specific renderer option.

A live drag exposed two more details of the same boundary. The table painted a dragged card when it visited that card's pile, so later piles could cover it. On release, it cleared the drag before recording the animation's start, making a drop jump back to the source slot. The table now paints dragged and moving cards last and starts drop or snapback motion at the pointer's release position.

Klondike's draw-three waste also exposed a layout bug in the old game: every draw extended the fan until it covered the foundation slots. The library now keeps the full waste pile for undo and recycling while showing only the latest three cards. Solitaire gained a Hint button that reads the same legal-move rules used for dragging and highlights the relevant cards and destination for each of its four variants.

The question of unwinnable games needed more care than a Hint button could provide. Solitaire now reports dead ends that can be proved from the current state: no legal continuation in Klondike, FreeCell, or Spider, and exhausted rank complements in Pyramid. It deliberately leaves uncertain positions playable. A fresh Klondike deal is constructed with a known winning sequence: each suit advances in rank order, the tableau exposes those cards in that sequence, and draw-three stock groups place the next required card on top of the waste. A replay test completes generated deals through legal foundation moves under both draw rules. This gives the requested guarantee without making the Wrench host know anything about cards.

Klondike also offers Draw 1 and Draw 3 on the same deal. The constructed stock order has a winning path under either rule. Exercising rapid stock clicks found that the second click was being treated as a double tap for automatic foundation placement; stock double taps now draw again as expected.

Visual hints needed their own loop check. The first pass treated any legal move as useful, including moving a card out of a foundation or cycling it among equivalent tableau piles. Hints now leave foundation cards in place, avoid empty-column shuffles, and remember board positions reached while following hints. A replay test moves the same card across two equivalent piles and confirms that the next hint does not send it back to a visited position.

Dealing exposed a timing seam between Wren and the Canvas host. Paint requests could arrive while a new layout was still being assembled, and a slow first frame could use up the animation's wall-clock time before showing it. The card table now queues the deal motion, starts its clock on the first Canvas update, and asks for a paint after the motion is ready and when it finishes. A delayed-frame test and a browser recording cover the start, movement, and final tableau; opt-in `card-table/dealDebug` and `yore.wrench.frameDebug` logs trace both sides if a missed frame recurs.

The game rules needed scrutiny too. Hearts' deck represents an ace as rank 1. An early AI pass check looked for rank 14, and trick resolution treated that 1 as the lowest card. The pass check now uses the actual deck value, while a Hearts-only rank helper maps an ace to 14 when comparing tricks and choosing plays. Solitaire still uses ace as 1 for its own foundations.

Moving the table also exposed less visible coupling. Generic tests and comments still named the removed CardTable control. Regenerating Wren bindings removed the obsolete host API, and the remaining fixture expectations were updated to the new Toolbox. The examples test runs both games on the real Wren VM; a browser pass checked the rendered cards, variant switching, and the statistics popover. The full repository suite passed after the cleanup.

The lesson from this port is that a reusable library boundary has to include the interaction surface, not just data structures. The visual check caught problems that compilation could not, and the game rules check caught an ace that looked perfectly fine on screen.
