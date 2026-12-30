---
title: "Deleting the disc format nobody ships any more"
date: 2026-11-22T14:27:28Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey (Claude Code session 995c80ac-0ee7-40b8-8998-b42e9a1381a4)"
pr: https://github.com/codebutler/yore/pull/2465
tags: [atlas, tiger, cleanup, disc-packages]
summary: >
  Every Atlas TIGER edition is now published in the compact street format, so
  the old pmtiles reader, builder, fixtures and workflow branch came out. The
  interesting part was what to keep, and what to do for someone who still
  has an old disc installed.
---

Atlas spent a few weeks carrying two disc formats for its TIGER editions. The
legacy one drew roads from a tippecanoe `roads.pmtiles`, routed on `local.bin`
and `graph-geom.bin`, and found addresses in v1 shards. The compact "street"
format put everything into `streets.bin`, a v3 graph, `lines.bin` and v3
address shards, and fit a whole year on a CD. The compact-disc spec's Phase 5
said: once every year is republished in the new format, delete the old one.
Every edition from 1992 to 2025 is now street-format, so this session did the
deleting.

![Atlas routing from 199 Cow Hill Rd, Clinton to Middletown on the street-format CT 1992 fixture: 21 mi, the route drawn over the streets.](assets/atlas-retire-pmtiles/street-route.png)

## The obvious half

The reader side was easy to find, because the type system already knew about
both formats. `TigerMeta` and `TigerFiles` were unions of a `pmtiles` shape
and a `street` shape. Collapsing each to the street shape made TypeScript
point at every place that still branched: `openPmtilesSource` in the planner,
the v1 branch in `openAddressShard`, the `local.bin` line in the route
client's debug output, and `loadTiledDisc` in the data source.

The builder lost `--format`, `--max-zoom` and `--any-tippecanoe`, the
tippecanoe run, `buildRouting`, the `TileSpool` that wrote `local.bin`, and
the drawing NDJSON every county used to spill to disk. `scripts/atlas/tippecanoe.ref`
stayed: the terrain and hydro workflows build tippecanoe from the same pin.
The vintage workflow lost its `format` input and its tippecanoe step. The
pmtiles CT fixture (21.8 MB) and its three pins went too.

## The less obvious half: the orphan chain

Deleting `buildRouting` orphaned `runBuckets`, the legacy bucket pass. That
was worth following, because `buckets.test.ts` used `runBuckets` to test
things that still matter: copies of one chain that disagree must fail the
build once and name every chain, a provisional (P) copy merges into a
confirmed (A) one, and a county that files a chain backwards must not mirror
its address entries. The street pass merges with the same `mergeCopies`, so
those tests moved onto `runStreetBuckets` and its `merge` stats instead of
being deleted with the code they used to drive. The parity tests that only
compared the two formats (`format-parity`, `address-parity`, `stitch-timing`
and its `timing-bar`) went.

One branch of the chain needed a different answer. The router's own tests
build an in-memory fixture by encoding a graph and chains-by-tile with the
old v2 graph and `ATL1` tile codecs (`routingFixture` in
`scripts/atlas/tiger/routing-fixture.ts`). No disc carries those bytes any
more, but `graph-router.test.ts` reads the fixture 86 times and names roads
by TLID. A trial swap to the street fixture, whose chain ids are not TLIDs,
failed seven tests. Porting that file is its own job, so the codecs moved
out of the app instead: they now live in `scripts/atlas/tiger/routing-codecs.ts`
beside the fixture, and the shipped `format.ts` keeps only the model the
street readers produce.

## Someone still has the old disc

The channel already offers anyone with a pmtiles disc a newer street
version, so online they simply see "Update available". The gap is offline:
when the package host cannot be read, the resolver falls back to the
installed disc and calls it current. Before this change, Atlas would then
mount it and happily read `roads.pmtiles`. After it, there is nothing left to
read it with.

The fix keys on the edition, not on the meta alone. Detailed's meta has no
`format` either, and a pmtiles disc built before directions has no `tiger`
member at all. So `isRetiredDisc(edition, meta)` is true for a TIGER edition
whose meta says anything but `format: "street"`. Three places use it. The
disc-status holder marks such a disc stale, so Layers shows "Update
available" and an Update button. `loadFromDisc` and `editionData` throw a
`RetiredDiscError` instead of reading. And the map, catching that error,
says "That edition's disc is out of date. Update it in Layers." instead of
the generic failure line.

To check it, the old ISO came back out of git (`git show origin/main:…`),
was installed as `atlas-1992` with the package host refused, and Atlas was
relaunched: no crash, no page error, the road-less map, the out-of-date
message, and the Update button in Layers.

## Keeping the pins honest

`compare-pin.test.ts` compares the committed fixture's record with its
committed pin, so it cannot notice a builder change. The local source
mirror no longer has 1992, so the real check was a fresh CT 2010 build from
the NAS mirror (29 s), compared with `atlas-2010-ct-street.json`:
`identical`. The county pass and the disc writer are shared by the record
years and the shapefile years, which is what makes that one build a fair
test of the street output.

## What to take from it

- When two formats live in a union type, collapse the union first. The
  compiler then lists every branch you need to delete.
- Follow the orphan chain, but look at what the orphaned tests were
  checking before deleting them. Several were the only tests of behaviour
  the surviving code still has.
- "The channel will offer an update" is true online. Decide what happens
  offline, when the installed disc is the only answer.
- A test that compares two committed files proves nothing about the code
  that produces them. Build once and compare.
