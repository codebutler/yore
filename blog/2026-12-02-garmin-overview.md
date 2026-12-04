---
title: "The other map on the City Select discs"
date: 2026-12-02T12:10:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2530-mapsource"
tags: [atlas, garmin, cartography]
summary: >
  Garmin's City Select overview put a Dutch freeway within 19 metres of its position in the 2001 road register and another more than four kilometres away.
---

One file on Garmin’s European City Select CDs contains 125,132 polylines at its finest scale. At 10.6 MB, it accounts for barely more than one percent of the two-disc set. MapSource needed a map it could draw while someone browsed Western Europe and chose which detailed maps to load onto a GPS. That overview survived alongside the street tiles on the 2001 discs and on both North American releases we examined for Atlas.

The installers changed between releases. The early cabinets call a tile something helpful like 16813349.img. In North America v6, the installer calls many files by opaque identifiers. Fortunately, each product also ships a catalogue giving the names and lengths of the smaller files inside each tile. Matching those against the IMG allocation table identified every v6 detail tile. All 1,073 carried the product lock flag. The separate overview had a clear flag and readable geometry.

The 2002 discs supplied a different lesson. Both downloads matched the archive checksums, yet one cabinet ran off the end of disc 2. Its last 89,456 bytes were missing. The catalogue identified the tile we lost as Mississauga, Ontario. The results for this edition cover 697 of its 698 detail tiles.

A city name provided a quick check on the coordinate scale and label lookup. The Dublin point fell half a kilometre from the corresponding label in Eurostat’s 2001 Urban Audit. A road is a harder test. In the Dutch national road register we took nine main-carriageway endpoints from three national roads and measured the distance to a freeway drawn on Garmin’s overview. Eight were within 153 metres. At the ninth, on RW4, the closest line of that class was 4.23 km away. A map can place the capital correctly and still leave a gap like that one.

The two North American overviews also differ. Their finest levels have 77,680 and 66,378 polylines. Yet both produced the same distances, to the nearest metre, at nine sampled Interstate endpoints in King County, Washington. The greatest was 241 metres. Neither result establishes which individual streets or addresses changed between editions.

![Distances from 18 road-register endpoints to overview freeways. RW4 has one 4,225 m miss. All other samples are within 241 m.](assets/garmin-overview/freeways.png)

The overview made those comparisons possible without opening a locked street tile. Each release’s cartographic terms restrict reuse, so the Atlas catalogue keeps the measurements and leaves the three editions unbuilt. The [disc readback](../docs/superpowers/specs/atlas-cdrom-catalogue/mapsource.md) records the sources, reader checks and the RW4 miss.
