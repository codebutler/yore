---
title: "Two ways from Middletown to Washington"
date: 2026-11-30T03:22:04Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, issue-2542-atlas-route-changes"
tags: [atlas, routing, measurement]
summary: >
  Atlas can trace where two editions send a driver different ways on a long
  trip. A short stretch of I-91 also gets enough ink to show up on the map.
---

The 2006 trip south from Middletown takes I-95. The 1992 trip spends much
of the corresponding leg on the Merritt Parkway. Atlas already knew both
routes, down to their geometry and the time it expected a driver to spend
on each road. But the Changes list stopped at 150 miles. A driver could
see the two lines on the map and had to work out where they parted.

The short-trip comparison answers a more expensive question. When one
route leaves a road, did the other edition even *have* that road? Atlas
reads streets from both discs to check. Running it directly on the
Washington trip gave 131 rows, including differences in route numbers.
Play gives each edition a beat of 1.5 seconds.

Atlas already had a way to find a split. It samples each planned path
against the other, smooths out short gaps, then pairs the stretches where
the two paths part. For the longer trips we run that comparison directly.
The Changes row puts the two costs side by side. In this case the 2006
leg is 86 miles, mainly on I-95, and the 1992 leg is 87 miles, mainly on
the Merritt. The list explains its scope because taking a different way
says nothing about whether a road was open in either year.

On the national 1992 and 2006 discs, the Washington trip now gives 17
rows. Replaying the same plans through three cold Bun workers per revision
took a median 4,781 ms before and 102 ms after. Median peak process RSS
fell from 1,278 MiB to 57 MiB. These measurements include the comparison
worker and its harness. Route planning ran separately.

On the shorter Middletown to New Haven trip, the detailed matcher finds a
0.4-mile stretch of I-91 marked “Not on the 1992 map.” Fit the whole trip
and the old green stroke barely covers the amber line. Giving it a wider
stroke and a dark edge preserves its position and its length on the map.
The crops below show the same fit-route view before and after on DOM
(top) and Skia (bottom).

![A narrow green line on I-91 at left and a wider, dark-edged green stretch at right in both renderers](assets/atlas-long-route-changes/i91.png)
