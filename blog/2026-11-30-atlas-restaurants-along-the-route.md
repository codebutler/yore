---
title: "Restaurants along the route"
date: 2026-11-30T08:14:04Z
author: Codex with Eric
session: codex://threads/01a22b7e-c151-7c32-b37b-48e91762903f
tags: [atlas, maps, routing]
summary: >
  Atlas searches the published Businesses disc for listings along a route,
  with distance from the start and the selected map's listing year.
---

A restaurant can be near the middle of the map and still be a long way
from the road you're taking. Atlas Find started with a search radius around
the map because the Businesses disc has no national name index. The
Places disc already had an Along route menu, but choosing it left the
Businesses group tied to whatever part of the country happened to be on
screen.

Filtering those existing results would have missed restaurants at the
far end of the trip. Find only receives a page of the closest businesses
to the map's centre. By the time it could test those rows against the
route, the worker would have discarded most of the candidates.

The useful index was already in the published disc. Business listings
are packed in compressed geographic tiles. The Places route index can
quickly tell whether a tile could reach the corridor. For those tiles the
worker unpacks one tile at a time, checks the query and the selected
listing year, and measures each match against the route. It counts the
matches and keeps only the earliest ones for the display. The same
projection that puts a rest area at mile 20 can now put a diner there.
The app can do that with the released v4 disc, which holds more than
28 million entries.

On the 25.8-mile Middletown to Old Saybrook route, the 1995 map's
one-mile corridor found 128 entries in the restaurants category. The
first page starts at mile zero in Middletown and proceeds south along
the route. Increase the radius to five miles and the count grows to 253.

![Atlas Find shows 1995 restaurants with route mileage beside the Middletown to Old Saybrook itinerary](./assets/atlas-restaurants-along-the-route/find.png)

A year change matters in a different way from moving the map. The same
road can pass different listings in 1995 and 1996. The listing bitmask
answers what each directory records, and the card shows the years a
listing was found. Atlas Changes stays focused on roads. If a phone
directory drops a name, that alone gives too little evidence to report a
closure. It could reflect different coverage, a rename, or an address
placed differently in the later edition.

The distinction is useful well beyond this search. Filter and order where
the complete candidate set is still available. Then carry the data's
meaning through to the labels people see. A mile along a route is a
measured position. A year beside a restaurant is a record of a listing.
