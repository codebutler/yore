---
title: "Two lines called Damrak"
date: 2026-11-30T07:52:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2523-mappoint-europe"
tags: [atlas, mappoint, amsterdam, maps]
summary: >
  Two ten-vertex lines on MapPoint Europe 2006 put Damrak on the map.
  A road-register comparison explains why the edition offers street search
  and leaves directions disabled.
---

Type **Damrak** into the Amsterdam–Utrecht slice and Find offers three
streets. Damraklaan lies southeast of Amsterdam. Damraksteeg is a side
street. The exact hit takes you to Damrak, where the map records two
ten-vertex lines under the same name. One has arterial styling and one has
local styling. Both survived the trip from Microsoft's disc.

![Europe 2005 with Damrak selected and nearby streets labelled](./assets/atlas-damrak/amsterdam.png)

The geometry comes from the 2005 NAVTEQ survey on the owner's MapPoint
Europe 2006 DVD. A street part points to an anonymous road category.
Its name lives in a label block for the same cell. Each label gives part
numbers within one category's geometry. Skipping unnamed parts while
counting would move the names onto the wrong roads.

A different kind of boundary shows up when a street runs off the edge of
a source cell. Coordinates go from zero to 1023. At that scale a point
on the east edge lands exactly on its neighbour's west edge. The builder
can hand interior streets straight to the tile writer and keep boundary
parts on disk until it knows how many ends meet there. When exactly two
from different cells match in category, type and names within their
district, it joins them. Ambiguous intersections keep their original ends.

The first browser run found Damrak and selected its location. Looking at
the map showed an omission that checking the Find result had missed. The
canalside streets had geometry and styling, but no names on screen. The
drawing worker now reads the visible tiles' own name blocks at street
zoom and passes a spaced set of labels to the map. Singel and Nieuwezijds
Voorburgwal give you bearings as you pan away from the selected street.

The Amsterdam–Utrecht slice holds 5,019 kilometres of lines. Routing by
shared endpoints puts only 4.62% of that distance in the largest component.
Of 46,926 chain ends, 20,216 land on interior vertices. To check the other
hazard, false motorway connections, we compared 24 apparent junctions
with 498 on- and off-ramp sections from the Dutch road register. Sixteen
had a ramp within 300 metres. Atlas requires 90%. A search result can
take you to Damrak with considerably more confidence than these lines
can tell you how to drive there.

Across the full survey, the same search reaches just over four million
street names and districts. The name list alone expands to 737 MB, too
large for a single string in Chromium. Atlas now reads it in batches in
a worker and returns the visible matches. The entire 16-country edition,
including 14.9 million road chains, fits on one 448 MiB disc.
