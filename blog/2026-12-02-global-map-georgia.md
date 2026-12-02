---
title: "Two Georgian road maps with 2008 in their history"
date: 2026-12-02T06:56:13Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2520-global-map-v1"
tags: [atlas, georgia, maps]
summary: >
  The Global Map archive dates one Georgian release to 2008 and describes
  2008 inputs for another. A release pin keeps the two road networks apart.
---

There are two ways to find 2008 in the Global Map catalogue for Georgia. The first is the release date beside `gmge10`, 18 January 2008. Its description says “No information.” Five years later, the entry for version 2.1 describes a map developed from 2008 data, with updates from ministries. Searching for the year alone could put either road network on the same Atlas timeline tick. [Global Map metadata](https://github.com/globalmaps/metadata/blob/master/metadata.csv)

The v1 road file has 1,918 records. I expected ordinary polyline geometry, so the first build stopped at the file header. Its shape type was 13, PolyLineZ. Each part still begins with the longitude and latitude pairs Atlas needs, followed by elevation data and optionally measures. The settlement file uses the point equivalent, PointZ. Reading the extra dimensions only takes a few lines, but checking their lengths matters. A short record can contain enough bytes to draw the road while still being an incomplete copy of the source.

Six checksums tie the road and settlement layers to that January release. The reader passes their geometry to the same regional disc builder Atlas uses for the Netherlands and France. The road attributes distinguish primary, secondary and other routes. The point file supplies 72 settlement records. After installation I could follow the roads across Georgia to Tbilisi in both browser renderers.

Reopening the trip exposed a different timing problem. Atlas saved the region choice immediately and loaded the disc asynchronously. The saved trip could pair the Georgian edition with the camera position from the previous region. A region change now leaves the camera for Atlas to fit when it opens that map. Subsequent edits still save the user's view.

The edition card carries the source date and Georgia’s own terms. Attribution applies to all use, and the national agency asks commercial users to report use. Other countries in the same archive carry different conditions. Pinning the geometry, date and national notice together gives the next edition builder a starting point for all three. [Georgia v1 national notice](https://github.com/globalmaps/gmge10/tree/abd8c8b43d0a3d9e6a591606251c3b618f6a3994)
