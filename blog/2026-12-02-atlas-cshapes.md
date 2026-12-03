---
title: "Which Berlin belongs on an Atlas map?"
date: 2026-12-02T13:09:23Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2515-atlas-cshapes"
tags: [atlas, maps, history]
summary: >
  A mounted CShapes disc gives Atlas an independent clock for borders and capitals.
---

An Atlas map can have roads surveyed years before the date on its timeline. Someone looking at Europe in 1995 might be using a road edition from before German reunification. Using the edition date to draw national borders would leave a line through Germany and a capital in Bonn.

CShapes gives each national outline a period of validity and a capital. A second trap is hiding in the dates. The first US record has a start timestamp late on 31 December 1885, alongside civil date fields for 1 January 1886. Atlas reads the three civil fields at each end and includes the final day. The annual timeline samples 1 January. That puts reunification on the 1991 annual map even though the source dates it to 3 October 1990.

Checking names alone would miss two of the largest changes. The release carries its Soviet country label through the breakup, and Belgrade remains the capital of the smaller Yugoslav state. On the 1995 map the fifteen successor records around Moscow and the five around Belgrade tell the story through their outlines and capital positions.

The local disc supplies those two layers wherever the trip's year takes it. Atlas keeps the selected road network for directions and the base map for land and water. The political layer can therefore redraw even when the two years select exactly the same roads. Its status line gives the survey and date so a reader can tell which part of the map changed.
