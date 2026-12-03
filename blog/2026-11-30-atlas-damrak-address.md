---
title: "Which end of Damrak is number one?"
date: 2026-11-30T08:05:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2524-europe-addresses"
tags: [atlas, mappoint, amsterdam, addresses]
summary: >
  The Dutch street dictionary consumes 945,714 house-number pieces in order.
  Amsterdam and Utrecht's road registers help put those numbers on the correct side.
---

The last two vertices of a line called Damrak carry the numbers 12 through 1.
The first vertex of that line lies several blocks away. Putting the range on
the whole line would give a plausible address on the right street and a
different front door.

MapPoint Europe 2006 keeps the line, its label, and its house numbers in
different streams. The name dictionary lists the cells in which a street
occurs. Each cell has pairs of small integers. The Streets & Trips decoder
provided a way to read the pair. The first integer selects a geometry from
the country's table. The second counts consecutive rows in the house-number
stream. Reading the dictionary in order consumes every one of the 945,714
Dutch rows, including when one name continues into the next compressed block.

Each row supplies a part ordinal within the selected geometry, a starting
vertex, and a vertex count. The Amsterdam–Utrecht fixture touches cells
with 58,602 rows. Every interval fits. Across all 16 countries, 116 of
20,302,606 rows fail that test. Their small number makes them easy to miss
in a regional test. The all-country check counts them explicitly.

A valid vertex interval still leaves a choice of sides. We compared the
middle segment of each numbered run with nearby, equally named segments
in the Dutch national road register. If the two lines point in opposite
directions, the register's left side becomes the map's right. On streets
with even numbers on one side and odd numbers on the other, that gives a
check independent of the decoder. Calling the first side left agreed on
154 of 156 side comparisons in central Amsterdam and 95 of 103 in Utrecht.

Damrak has a further wrinkle. A range starting at 12 and ending at 1
contains both parities. Atlas's US lookup traditionally checks the parity
of the starting number. Applying that rule here would exclude the end of
the range. The European lookup accepts both parities when the two endpoints
differ. It checks the town or the disc's postcode district, then interpolates
along the address piece in its original vertex order.

![Atlas Find showing Damrak 1, Amsterdam, postcode district 1012, on the installed European fixture](./assets/atlas-damrak-address/find.png)
