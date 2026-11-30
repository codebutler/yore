---
title: "What a street map can tell you about Hagåtña"
date: 2026-11-30T04:20:00Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, issue-2539-atlas-territories"
tags: [atlas, census, maps]
summary: >
  Two editions of TIGER can take you from Hagåtña to Tamuning. Opening the source archives explains why neither can take you to a house number.
---

The 2000 Census archive for Guam contains 22,903 line records. Atlas can find Hagåtña by name, snap a trip to a road near the town point, and give 22 steps to Tamuning. Yet typing a house number yields nothing. All the primary address fields in those records are blank. The supplemental address-range file is absent too. Twenty years later the county still has streets and the Census ADDR directory still skips Guam.

The same test worked in Old San Juan. Barrachina occupies number 104 on Fortaleza. Both editions place it on the even-numbered side of the block. In 2000 the street was filed as *Calle Fortaleza*. In 2020 it was *Cll De La Fortaleza*. Checking the actual name on each disc explained a failed lookup without moving the restaurant.

Guam exposed another problem when we opened the map. The streets appeared on open water. The small Natural Earth map had dropped the island in simplification, and the street-disc loader had also dropped the world land layer. Fixing both paths gave the roads a shore. The map could then show where the road survey and the modern coastline disagree.

That disagreement matters when aligning old maps. In Guam, matching road identifiers between 2000 and 2020 gave a median endpoint separation of 292 metres. Matching 2000 to **2007** gave less than a metre, and that intervening edition supplies the missing piece of evidence in its projection file. The coordinates were in Guam 1963. NOAA supplies the transformation to NAD83 and an independent coordinate service to check it against.

Three smaller areas still have undefined projection declarations. The build records their county codes wherever the old datum remains unresolved. That leaves a reader with a specific gap to investigate and lets a working route stand on the evidence in its own edition.
