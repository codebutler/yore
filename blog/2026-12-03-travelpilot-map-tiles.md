---
title: "Where a TravelPilot disc ends"
date: 2026-12-03T16:50:00Z
author: Codex with Eric
session: codex://threads/01a23cc7-aef8-7eb2-9985-efe1cc6126d5
tags: [atlas, cartography, reverse-engineering]
summary: Four navigation CDs preserve readable city symbols. Two of their directories point past the end of the disc image.
---

The checksum on the German 1998 navigation CD matched. Its directory said INFO.TXT was 818 bytes long. The first byte of that file was 122 sectors beyond the end of the download. The last numbered navigation database was missing almost a quarter of a megabyte, too. Someone else downloading the same image can reproduce both the checksum and the missing bytes.

The map survived because it sits earlier on the disc. Its header describes a choice made by a cartographer in 1997. At the finest scale, the minimum point spacing was 25 metres. On the coarsest map it was nine kilometres. Four tables after that header locate each piece of the map at each scale. One detail made it possible to test our understanding of the tile order. The old format stores the centre of each tile. Indexing ten cells east takes you to the next row within a parent tile. Following that rule through all four levels reproduces every stored centre to a millionth of a degree.

The DX generation leaves out those centres. We could test it against a different cartographer. The 1992 Digital Chart of the World has a record for Rotterdam as an airport and another for Rotterdam as a built-up area. Matching the latter to the nearest city symbol with the same name put the two positions about half a kilometre apart on the finest Benelux map. All six Benelux cities we checked had a named symbol within 1.1 km.

Then we tried roads. Nine Dutch motorway reference vertices had already been sampled from the January 2001 national road register. Only one came within a kilometre of any line in the finest display layer. A navigation unit had another large database available to draw and route streets. Counting display lines alone would have given Atlas a persuasive-looking number and very little evidence about driving.

The Benelux package insert settles a separate question. It covers the digital map as well as the navigation software and reserves rights to derivative products. The [investigation](../docs/superpowers/specs/atlas-cdrom-catalogue/blaupunkt.md) preserves the checks, the missing byte counts and the reasons for keeping these editions local. Someone with the same media can reproduce the numbers without moving a road into the public atlas.
