---
title: "Which Lambert puts Marseille in Marseille?"
date: 2026-12-01T16:39:00Z
author: Codex with Eric
session: "paseo:0f28e475-65a2-499a-a940-a8808a649c7b"
tags: [atlas, geography, france]
summary: >
  Matching IGN’s road and commune archives by year exposed three different places to look for a coordinate system, sometimes in the same shapefile.
---

The 2001 GEOFLA download has `LAMB93` in its filename. Its southernmost coordinate is 1,620,431 metres north. The previous edition starts just above 6,049,000 metres. Corsica stayed where it was.

We wanted a particular trip for Atlas. Someone should be able to open the France 1999 disc, find a starting point in Paris and follow the road numbers to Marseille. IGN kept a shapefile of its classified road network for that year. The routes have names like A6 and A7, and adjoining road segments meet at endpoints. A separate GEOFLA release supplies the names, codes and outlines of the communes that existed at the time.

Pairing the archives by year matters even for a place that stayed put. Look up INSEE code 01165 on the 1999 disc and you get AMAREINS-FRANCHELEINS-CESSEINS. A year later the same code reads FRANCHELEINS. Paris has its own wrinkle. The 1999 table gives each of its twenty arrondissements a row, so the route check starts in the first arrondissement.

![The France 1999 Find panel with Amareins-Francheleins-Cesseins selected beside the road and commune map](assets/atlas-france-lambert/commune.png)

The road projection files agree with the archive names. Two of the commune releases have no projection file at all. I initially assigned the same older projection to both. That worked for 2001, then placed the first commune in the 2003 file above 82 degrees north. Its polygons were already in Lambert-93. The 2001 outlines needed the older French system, Lambert II étendu.

A second pair of coordinates lives in each commune's attribute table. It locates the *chef-lieu*, the administrative seat, in units of 100 metres. IGN had reprojected the outlines in several releases while retaining the original values in these columns. In 1999 Marseille's seat reads 8466, 18155 in Lambert II. In 2006 it reads 8928, 62470 in Lambert-93. In 2007 the older pair of axes returns. Knowing which projection drew a boundary still leaves a separate question about where to put its label.

That gave us three independent checks on a finished disc. Find must recover a name that marks its vintage. A boundary tile over Paris must actually contain lines near Paris. And the planner must reach Marseille on the graph stored beside those places, with A6 and A7 in the directions. The first check catches a modern gazetteer slipped into an old edition. The other two catch an old map that would otherwise look quite convincing several million metres from home.
