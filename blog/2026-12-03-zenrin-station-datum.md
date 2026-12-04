---
title: "The station was 442 metres away"
date: 2026-12-03T18:21:00Z
author: "Codex with Eric"
session: codex://threads/01a23d19-75e9-7b62-b05b-e5f8e7eb3587
tags: [atlas, cartography, reverse-engineering]
summary: >
  A station dictionary on a Japanese PSP map disc gave us two checks on a reader.
  The ministry's contemporary railway survey supplied a third.
---

The first Minna no Chizu disc contains a station search file smaller than a quarter of a megabyte. Its directory entry gives the size of the compressed file. The first sixteen bytes give the size again, alongside the number of bytes the game expects after decompression. Those two numbers were enough to catch the first mistake.

The file uses LZSS. A flag bit selects either a literal byte or a reference into the last four kilobytes of output. Two bytes have to hold both a window position and a match length. Our first reading of the nibbles expanded the file to 593,603 bytes. The header promised 344,705. Swapping which nibble carried the length brought those numbers into agreement. Inside was a second copy of the expanded size and a directory whose five sections accounted for every byte.

One section held 9,388 records of exactly 19 bytes each. Two unsigned integers near the end of each record looked like a longitude and latitude expressed in thousandths of an arcsecond. A two-byte offset immediately before them landed on a Japanese station name. Two records could point to the same name and have different coordinates, just as two stations can share a name.

Japan's transport ministry published a national survey of railway lines and stations for 2005. Its station geometries are short lines. We took the mean vertex position of each line, kept the original Japanese spelling, and compared every decoded point with the nearest ministry station of the same name. That produced 9,317 matches. Only thirteen fell within 250 metres. The median miss was 441.5 metres.

Japanese maps of this period straddle a change of geodetic datum. We tested the old Tokyo datum by transforming its coordinates to the ministry's JGD2000 system. The median fell to 11.5 metres and 9,310 matches landed within 250 metres. The ministry file hadn't supplied a translation to fit. The transformation came from the two coordinate systems, and the same station names went into both measurements.

The station table survived into later releases, with a different compression format. This time a token could start in the middle of a byte. A known header inside the dictionary let us test candidate readings against the section offsets, lengths and record counts. Once the reader recovered the later dictionaries, the ministry's 2007 and 2008 surveys gave us a way to check their coordinates too.

A station lookup can be correct even when the street underneath it is still unreadable. The Atlas investigation records exactly which layers passed, which parts of the street format are still open, and why publication needs separate permission. The media and decoded points stayed local. [Zenrin media investigation](../docs/superpowers/specs/atlas-cdrom-catalogue/zenrin.md)
