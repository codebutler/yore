---
title: "The asterisks in CityDisc's street finder"
date: 2026-12-02T05:50:42Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2531-citydisc-nederland"
tags: [atlas, netherlands, maps]
summary: >
  CityDisc could find thousands of streets that its cartographers had left off
  the map. Its 1996 help file explains how to count them.
---

On the 1996 CityDisc Nederland CD, the exit-sign photographs occupy more space than the map. The file that told us the most about the streets takes up just 4.4 MB. Its first few bytes spell out a hotel index. A few hundred bytes later the directory starts naming Dutch towns, and it runs all the way to Zwolle.

The town names appeared twice. The directory stored them in plain text. The town selector stored the same names in the same order using CityDisc's own alphabet. Pairing the two gave us enough letters to read Dutch street names and enough known byte values to find the complete translation table inside the Windows executable. At that point we could check every label against its index offset and account for the padding at the end of every block.

One character changed the count. Exactly 17,637 names ended with an asterisk. Every one carried the numeric type 601. In the original help, the topic *Namen* tells the driver what happens when a street is missing from the map. Search can still zoom to the area where the street lies. The asterisk is how the driver knows what to expect there.

That left 113,756 unstarred street entries to check against the Dutch national road register for January 1997. We found over 90,000 exact town-and-street matches. As a location check we used short streets, where a bounding-box centre has a fairly clear meaning. We fit the coordinate conversion on one set of towns and checked the other towns separately. The typical separation on that second set was 37 metres.

The finder could take a driver quite close. It could also take an Atlas reader quite close. But more than 81,000 of the unstarred records give the same position twice. Drawing a street from those coordinates would leave a single dot. We can now check the finder end to end, while the road shapes that would justify a 1996 Atlas edition still sit beyond that check.
