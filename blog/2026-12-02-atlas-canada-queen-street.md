---
title: "The right side of Queen Street"
date: 2026-12-02T18:00:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2521-canada-rnf"
tags: [atlas, canada, maps, routing]
summary: >
  Three Canadian census road networks put number 100 on the same block.
  A 431-kilometre test drive exposed a turn that the map could never justify.
---

On the 2005 Canadian census map, one side of a block of Queen Street West carries a single civic number, 123. The other runs from 100 to 110. The file has enough information to put 100 on the right side of the street. It leaves out an equally important word from a mailing address: Toronto.

Statistics Canada also released a 2006 file that identifies the municipality on each side of a road. The annual files change identifiers, and a line that appears to trace the same road can have more vertices or run the other way. We compared the complete sequence in its original direction, rounded to the precision Atlas uses for street coordinates. The Queen Street block matched Toronto subdivision 3520005 on both sides. This also works at municipal boundaries, where reversing a line would quietly give its houses to the neighbour.

The map had a second question to answer. Could someone plan a trip from Toronto to Ottawa? The experimental 2005 disc returned a plausible 432 kilometres. The itinerary took Sherwood Avenue to Yonge Street, followed by Highway 401. It had gone straight from the surface street onto the freeway at their crossing. In the census network, both roads end one section and begin the next at that exact coordinate. We found the same problem at Avenue Road and Bathurst Street on all three maps.

The source can show genuine connections too. East of Yonge, a 2005 arc marked as a connector joins two sections of the 401 mainline. A routing engine needs to distinguish that junction from the overpass. The release discs keep the streets and addresses and leave Directions disabled. The address test and the driving test ended up asking the same practical question: what does the source actually tell us about the place where two things meet?

![Canada 2005 in Atlas. Find selects 100 Queen St W, Toronto, and Go To opens its card beside Bay Street.](assets/atlas-canada-queen-street/toronto.png)
