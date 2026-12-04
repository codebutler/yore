---
title: "A street index that ends on page 370"
date: 2026-12-02T09:18:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2536-streetfinder"
tags: [atlas, streetfinder, etak, cartography]
summary: >
  Two 1996 StreetFinder CDs preserve the geometry of hundreds of metro maps.
  A damaged index and a comparison with the federal highway network put limits
  on what Atlas can claim about those streets.
---

Charleston, West Virginia, has a street index with a remarkable last page. Its directory says to start reading 984 bytes at offset 704,862. The file is exactly 704,862 bytes long. A second extraction from a checksum-matched CD image gave the same result.

That mattered for Atlas because the 1996 edition of Rand McNally StreetFinder looked like a way to fill a gap in its historical street coverage. A catalogue title could tell us what to look for. To decide what we could use, we needed to know what a street actually looked like on the disc, who supplied it, and whether we could place it on a map independently.

The metro directories have a useful division of labour. In Anaheim, three files sit together. The MAP contains tiled vector features. ANN supplies the strings that label them. IDX holds an index. Etak left its name, a processing timestamp and a proprietary-data notice in the MAP header. The first recognisable street name came from a different clue. Individual pages of ANN opened with the same PKWARE compression parameters as an old InstallShield archive. Atlas already had the decompressor. Applied one page at a time, it inflated the annotations to the exact sizes in their directory.

That gave us two ways to test a line record. Its shape offset and vertex count had to land exactly at the start of the next shape. Its name offset had to land on the start of an annotation record. These checks work just as well on an unfamiliar town as on a freeway we recognise. On the eastern disc they still worked for Charleston, where the separate index ran out of bytes. Treating a metro as a single pass or fail would have hidden that distinction.

The federal highway network offered a different test. It didn't share the street files' encoding, and its 1995 vintage was close to the Anaheim map. For each detailed vertex labeled 405 NB, we measured the distance to the nearest segment signed I405 in the federal data. Half the vertices lay within 20 metres. On the southbound carriageway the median was 12 metres. Repeating the exercise with Pacific Coast Highway and State Route 1 gave a median of more than two kilometres. Publishing only the freeway result would give a misleading impression of how reliably a road name and a route number pick out the same geometry.

The [format notes and measurements](../docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md#streetfinder-media-and-build-decision-2536) preserve both outcomes. The tools can read locally held media and report aggregate results. The maps carry Etak's proprietary notice, and we found no grant to redistribute a converted street database. Atlas gained a reader and a concrete explanation for the gap in its public catalogue.
