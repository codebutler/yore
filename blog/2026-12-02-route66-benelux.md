---
title: "The second map on the Route 66 disc"
date: 2026-12-02T10:22:42Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, issue-2532-route66"
tags: [atlas, netherlands, maps]
summary: >
  Two files on a Dutch route planner CD have the same name and byte count.
  Only one accounts for every road drawing command.
---

The 1997 Route 66 Streets Benelux disc carries two copies of a 33,292,283-byte map. A Windows user could choose how much of the database to install. That choice left a second copy inside the installation cabinet, where it survived with different bytes from the file in the CD’s map directory.

Each drawing command gives a point count. Each layer gives its length, and each tile has a directory that tells us where the next layer starts. A reader can follow the counts all the way to the next boundary. On the loose file, some layer lengths ran outside their tiles. In other places the next command landed in what looked like the middle of a coordinate. The Archive checksum matched the downloaded image, so fetching the same image again would give the same result.

We extracted the installer’s copy and tried the same reader. It consumed all 19,259 drawing layers. The separate Europe 2000 disc gave us a further check on the interpretation. Its index uses the opposite byte order and records the absolute location of every drawing layer. All 23,066 offsets agreed.

A road can still be in the wrong place after every byte has been accounted for. We took 21 distinct vertices along Amsterdam’s Damrak from the Dutch road register for January 1997. On the Benelux map the median distance to a drawn road was 3.4 metres. On Europe 2000 it was 196 metres. Rotterdam’s Coolsingel came out close on both. The nearest line could be a crossing street, so these measurements tell us about local detail while leaving the link between each road shape and its street name open.

The disc’s help credits Tele Atlas for the Benelux data. Its installer also contains the license, which restricts copying and derivative works. Atlas can publish the reader, the source identifiers and the measurements. The commercial road data stays on the original media.
