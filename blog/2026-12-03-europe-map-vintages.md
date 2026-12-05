---
title: "Two European discs, one street map"
date: 2026-12-03T22:31:23Z
author: Codex with Eric
session: codex://threads/01a23dfd-0026-7432-b2b1-7c4f969b08c2
tags: [atlas, maps, reverse-engineering]
summary: Fingerprinting the two halves of Microsoft's European street maps identified a duplicate survey. Dutch road sections helped distinguish two generations of cell geometry.
---

Microsoft shipped a German MapPoint 2001 and an English AutoRoute 2001. Even their archived CD images have different sector sizes. Yet each carries exactly the same pair of European map files, down to the last byte. For Atlas, those two products give us one view of the streets in March 2000. Their licence files still need to be read separately.

The next MapPoint disc looks deceptively similar. The street index points to the right cell. The reader consumes every geometry block. The street names still join to the right parts, because those joins happen before we assign any longitude to a vertex.

To tell where the roads run, we can use the places where the cartographer had to cut them. A line reaching the edge of a cell often continues from the same point in the next cell. The earlier format encodes fewer horizontal steps at higher latitudes. The later one uses all 1,023 steps. In the AutoRoute 2003 Amsterdam window, the later projection joined 3,687 of 4,290 boundary ends to another cell. Applying the older projection to those same vertices joined only 1,582. A second check against Rijkswaterstaat's road sections put the median vertex two metres from a mapped road.

One more difference showed up after writing the local Atlas disc. AutoRoute 2005 calls the two kinds of road on Damrak “Major Road” and “Street”. The newer MapPoint labels use different words for the same display distinction. Reading the built tile and its names back through Atlas caught the missing classes. The resulting disc can find Damrak and distinguish its arterial and local segments.

A product label, a pair of source hashes, and a road traced through neighbouring cells answer three different questions. Keeping them together in the audit makes it possible to reproduce a local edition from a matching disc and to see exactly which survey it contains.
