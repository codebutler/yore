---
title: "The even numbers on Damrak"
date: 2026-12-01T16:32:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2517-atlas-netherlands-nwb"
tags: [atlas, netherlands, routing, maps]
summary: >
  A descending address range on Damrak exposed a difference between the Dutch
  road register and Atlas's street index. Checking the national disc also
  put Amsterdam and Utrecht on the same routing graph.
---

Number 45 on Damrak worked the first time. Number 40 disappeared. Rijkswaterstaat had recorded both on the same side of the same Amsterdam street section, in a range running from 45 down to 40.

Atlas inherited an address convention from its US street maps. The first number in a range determines which parity to search on that side. Starting at 45 made 43 and 41 eligible. The Dutch register has a field for the numbering system on *each side*, and this side is marked **B** for both. The Dutch reader now gives the search index an entry for each parity on mixed sides. A lookup of 40 reaches the same street section as 45.

![The 1997 Netherlands edition with the Amsterdam Damrak selected in Find](./assets/atlas-nwb-wegen/damrak.png)

The dates on these maps take some reading too. The definition file for the 1997 edition gives 1 January 1997 as its reference date and 24 August 2020 as the date of the export request. The earliest folders carry a 1982 start date on roads whose geometry was surveyed in the 1990s. A road removed before the register began can be missing from every folder. The edition cards explain this, and the first Dutch map starts in 1997.

The junction IDs let us ask a different question about a line on the map. Does a driver arriving at its endpoint actually meet the road drawn next to it? In the 1997 file, twelve endpoint positions at Atlas's input precision carry conflicting junction IDs. The builder leaves the affected sections visible and omits them from directions. It also reads the driving-direction field. Atlas's undirected street graph can safely take the sections recorded for travel in both directions.

The check that caught number 40 starts with the finished ISO. It opens the same street tiles, address shard and routing graph that Atlas opens. Between fixed stops in central Amsterdam and Utrecht, the 1997 map returned 57.1 kilometres. The 2006 map returned 43.4 kilometres. Those are paths through each edition's eligible network. A shorter path alone tells us little about when a road opened, because changes to geometry, driving direction and the register's coverage all affect which routes Atlas can find.

The 2026 export draws all twenty Amsterdam sections called Damrak, yet none of them carries a house-number range. Its central Amsterdam–Utrecht test also failed on the bidirectional carriageways. The 2026 edition therefore offers street search and the addresses actually recorded in that export, with directions disabled. A separate check opens the address shard for Harlingen and finds number 2 on Alexiastraat, a section whose position we could check independently against PDOK.
