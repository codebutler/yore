---
title: "The year the Tōkaidō line appears"
date: 2026-12-01T16:57:00Z
author: Codex with Eric
session: paseo://agent/574d983a-2279-4398-9991-b61edc2a89ce
tags: [atlas, gis, japan]
summary: Why a railway's opening year, a municipal survey date and a map disc's edition need three different clocks.
---

In the 1960 view, a mesh of passenger lines already connects the cities between Tokyo and Osaka. Five years later a heavier stroke crosses that mesh. Much of its route runs close to the conventional Tōkaidō line. Turning every railway on and checking that a line reaches Osaka would have passed in both years.

The source record gives the high-speed service a start year of 1964. Picking records by the first opening date of a railway would give the wrong answer for sections that later changed alignment or operator. Japan's Ministry of Land, Infrastructure, Transport and Tourism supplies a period for each version. Its end year is the last year to draw that version. Atlas uses an exclusive upper bound, so the reader adds one to a known end year. The codes 999 and 9999 need separate handling. The first means unknown. The second carries the feature through the survey date.

Municipal boundaries posed the opposite problem. Each survey repeats boundaries that survived the intervening mergers. The GML already identifies the curves shared by neighboring polygons. Reading each curve once avoids tracing both sides of the same border. Comparing the WGS84 coordinates across successive surveys lets an unchanged arc carry a single interval. Where a survey omits a prefecture, its boundary history has a gap. Zooming into western Tokyo and holding the viewport steady while stepping from 1950 to 1960 reveals several mergers in one screen.

The road edition has its own date. Before 1985, Atlas can draw a dated Japanese railway on its world land backdrop. At the World edition's timeline position the installed VMap0 roads become available underneath it. Keeping the switches separate makes it possible to inspect the opening of a Tokyo expressway in 1962 without confusing it with a line from a later chart.

The three sources also have different publication terms. MLIT permits commercial use of the historic boundary releases with the legacy terms, while applying noncommercial restrictions to passenger rail and the time-series use of expressways. A local builder can assemble the three together or produce a boundaries-only disc. The source references, release hashes and readers can travel independently of the disc image. [MLIT content terms](https://nlftp.mlit.go.jp/ksj/other/agreement_02.html)

The municipal boundaries have their own Atlas package. On a World map, checking Japan history opens Setup for the N03 disc. A disc mounted in Filer takes precedence, so an owner can open their transport build and return to the installed boundaries by ejecting it.
