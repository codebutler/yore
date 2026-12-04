---
title: "Two navigation DVDs, two ways to find a street"
date: 2026-12-03T18:20:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2538-atlas-sdal"
tags: [atlas, cartography, navigation]
summary: >
  A parcel address on one DVD and a six-byte index entry on the other
  let Atlas test two generations of in-car street data against TIGER/Line.
---

The NAVTECH name appears on two North American navigation DVDs a year apart. Atlas had catalogued them together as candidates for street maps between its 2000 and 2006 editions. The first directory read split the investigation in two. The 2002-1 disc held regional SDL files. The 2003 Chrysler disc had a three-gigabyte BAS file with the word ALPINE in its header.

The 2002 disc posed a question before we could read a single road. The contemporary SDAL reference illustrated a global file called 0.SDL and a map called 1.SDL. Neither name appeared in the directory. On this DVD the table of contents linked 28 filenames to numbered entries. The translated region labels led back to five regional pairs. Inside the north-central map, the same identifier appeared at the start of several root-index entries. Its low bits were 194. At 194 sectors there was no reason to expect an index. At 194 units of 256 bytes, the first four bytes repeated the entire identifier.

That repetition gave us a test. The high byte plus eight predicted the distance to the next parcel in the same units. Every new parcel could confirm or disprove the interpretation before the reader touched its payload. Within uncompressed routing parcels, block counts and record-length tables offered a second check. They led to node coordinates we could compare with the Census Bureau's road endpoints around Chattanooga. Moving the decoded points east and repeating the comparison helped distinguish a geographic match from the chance of landing near any street in a city.

Chrysler's reader starts somewhere else entirely. Its city, road-name and sign files have a directory with two offsets per group. In the road-name file the first group has 1,178 records. The difference between this group's index offset and the next is 7,068 bytes, exactly six per record. A four-byte position and a two-byte length account for the next level. Following that rule through all 1,012 groups lands on the last byte of the road-name file. The base map supplies a grid origin and spacing that put the first group in the Florida Keys, where the 2003 Census road file offers an independent name check.

Both discs stay out of the edition builder. A routing node can agree with a Census endpoint while its street name remains unread. A road-name record can match the Keys while its link to a polyline remains unknown. The physical Chrysler disc also credits three rights holders, and neither release comes with a verified grant to publish the map. The investigation leaves a reader that can repeat the measurements from private originals and a precise account of which joins a future investigation would have to prove. [Media evidence and reader](../docs/superpowers/specs/atlas-cdrom-catalogue/navtech.md)
