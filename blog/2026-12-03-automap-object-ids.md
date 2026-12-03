---
title: "Four bytes between two street maps"
date: 2026-12-03T18:26:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2526-atlas-automap-1996"
tags: [atlas, automap, addresses]
summary: A flag in the 1996 Automap engine explains why the Expedia reader could read some object cells and lose its place in most others.
---

Only 4,574 of the 36,396 object blocks on Microsoft's Automap Streets Plus CD made it through our Expedia Streets 98 reader. That was an odd result for two maps with nearly identical directories. Even the labels on the older disc read all the way to the end.

In the later map, every object name is followed by a four-byte external ID. The earlier engine tests the bottom bit of a flag before it reads that ID. When the bit is clear, it sets the ID to zero and moves on. The later reader was borrowing four bytes from whatever followed the name. Restoring that branch accounted for every row on the CD.

The geometry had a different economy. The engine can store two line lengths in one byte, even when a point feature falls between the lines. A point always has one vertex, so it needs no share of the byte. The coordinate accumulator also carries across part boundaries. Together those rules let the reader account for over 164 million vertices, down to the last byte of each inflated block.

Counting vertices says little about where a street actually goes. In Middletown we took all 527 references to local streets in one cell and looked for a TIGER road with the same base name within thirty metres of the referenced part. The match rate was 90.1% against the 1994 geocoder edition and 86.5% against TIGER 1999. Giving those references to any other geometry in the cell produced zero matches.

Atlas can now open the locally built map. Its year comes from the August 1996 map file. The box says 1997 Edition, and neither date tells us when a particular street was surveyed. The public repository carries the reader and measurements. The map stays with its owner.
