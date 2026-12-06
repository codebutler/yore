# Atlas: complete the years

**Issues:** #2511, #2513, #2539, #2544
Status: draft design for review (2026-11-18). This document adds to
`docs/superpowers/specs/2026-11-11-atlas-directions-design.md` (called "the
Atlas design" below) and changes it in the one place it names: §
"Superseded in the Atlas design". It is a design, not a task plan. Each phase
gets its own plan.

**Tags.** **[V: how]** means checked first-hand, either for this document or in
`.superpowers/data-sources-historic.md` (called "the research" below), with how
it was checked. **[U]** means unverified. Every [U] that a build depends on
becomes a check that fails the build, the same way the 1992 A0x codes were
handled. **[O]** marks an owner decision from the brief, and those are
binding. Anything not marked [O] is this document's recommendation.

## Intent

Atlas has three road years today: 1992, 2000 and 2006. This project gives it
**a timeline**: every road map of the United States that can be downloaded
easily, from the 1980 city street files to TIGER/Line 2025. Under them sit
the older layers that make the timeline go back further: railroads from
1826, canals, steamboat rivers, county lines as they were in any year, and
the Interstates opening one segment at a time.

The North Star angle is not "here are 30 old datasets". In this timeline the
CD-ROM atlas never stopped shipping editions, and the program kept every one
of them. You drag a year, and the country redraws to match:

- the 1850s railroads thicken across Ohio;
- the Interstates grow out of 1956;
- the 1980 city grids show which streets had addresses;
- TIGER's yearly snapshots show the subdivision that went in between 2003
  and 2005.

**Drive the year** is the payoff. Take a route, scrub the years, and watch the
itinerary change under it.

The honesty is part of that delight. Years with no surviving copy are shown
as gaps, with the reason given in one plain sentence, for example "No copy of
the 1994 edition can be downloaded today". A visitor who is used to maps that
know everything stops at a map that says what it does not know.

## Goals

- **[O] Every TIGER/Line release that is easy to download becomes an
  edition.** Specifically:
  - 1999;
  - the 2000-era releases;
  - 2002, 2003 and 2005 SE;
  - one edition for each year 2007–2025;
  - the existing 1992, 2000 and 2006.
- **[O] A "1980 city maps" edition** built from GBF/DIME (NARA, 338 SMSAs).
- **[O] National major roads from NHPN** (BTS ROSA P, data vintages
  1995–2015), with Interstate opening years taken from the NBER PR-511 /
  Baum-Snow data and matched onto the lines.
- **[O] Historic overlays:**
  - Atack railroads (1826–1911), canals and steamboat rivers;
  - Newberry county boundaries (the CC0 Library of Congress copy, or
    Newberry's own download);
  - GNIS historical features (the 2021 archive, 168,674 rows).
- **[O] Missing releases are named honestly in Layers and Help:** 1990, 1994,
  1995, 1997, 1998, 2004 FE/SE and 2005 FE.
- **A timeline as the one place to pick a year.** It must stay usable with
  30+ editions and must not grow into a 30-row radio list.
- **Directions and address search on every edition whose data supports
  them.** An edition whose data does not support them says so in plain
  words.
- **Compare years and Drive the year work across the whole catalog.** This
  covers routable editions only.

## Non-goals

- **[O] No logins.** That rules out openICPSR 158022 (1990 complete, 2004
  FE/SE, 2005 FE), ICPSR 8378 and NHGIS.
- **[O] No USGS DLG.** It is not available: off EarthExplorer since
  2025-04-08 [V: USGS EROS page, the research §C].
- **[O] No USGS historical topo rasters.** They are a future project
  (186,518 GeoTIFFs, 1.72 TB [V: the research §I]).
- **Delta discs** ("2011 = 2010 + changes"). Every edition is a standalone
  disc, the same as today. Deltas could save most of the R2 budget, but they
  also mean a new install model, so they go under Future.
- **TIGER/Line 2026.** It exists on Census (ROADS listing, 3,233 counties [V:
  the research §A.1]), but the brief ends at 2025. Adding it later is one
  registry row and one build.
- **TIGER 1997 from the MIT SIPB repack.** It can be downloaded, but [O] it
  stays out. The repacker's README says the copy was "being improved … by the
  correction of the original material" [V: the research §A], so it is not a
  pristine Census copy. Help names it.
- **Business listings from the phonebook discs on the NAS.** They are out of
  scope: privacy, and no licence (the NAS survey §3).

## Anti-goals

- **Two places to choose a year.** The Atlas design's one-place rule applies:
  the timeline in Layers is the only year control. It also drives Drive the
  year (see "Superseded in the Atlas design").
- **Modern roads drawn under an old year.** A year that has no road edition
  shows no roads. It never falls back silently to the Natural Earth built-in
  highways (see "Non-routable editions").
- **Guessing.**
  - An opening year that matched onto no line is not drawn.
  - An overlay feature with no date is labelled undated. It is never pinned
    to some arbitrary year.
  - A field layout that has not been confirmed from its data dictionary fails
    the build.
- **Nostalgic chrome.** No CD-ROM jewel-case picker and no "insert disc 7".
  The timeline is a modern control showing old data.
- **Atlas-specific code in shared layers.** Anything new the toolkit needs
  (tick marks on a slider) is generic.

## The edition catalog

### One edition per year

The timeline holds **at most one road edition per year**. When two sources
cover the same year, the richer one wins: TIGER, then NHPN, then DIME. Every
road edition has the id `atlas-<year>`. That keeps `atlas-1992`, `atlas-2000`
and `atlas-2006` stable, which matters because `.trip` files store the
edition id. `tigerEditionYear` keeps working too.

The 1980 DIME edition is `atlas-1980`. The overlays live on one separate disc,
`atlas-history`.

| Year | Edition | Source | Kind | Routable | Addresses | Notes |
|---|---|---|---|---|---|---|
| 1980 | 1980 city maps | GBF/DIME (NARA 594203) | `dime` | no | yes, see below | 338 metro areas, urban cores only [V: the research §B] |
| 1992 | 1992 | TIGER/Line 1992 | `tiger-rt` | yes | yes | exists; NAD27 → NAD83 |
| 1995 | 1995 major roads | NHPN v1995 | `nhpn` | measured first | no | recommendation; no TIGER 1995 copy |
| 1997 | 1997 major roads | NHPN v1997 | `nhpn` | measured first | no | recommendation |
| 1998 | 1998 major roads | NHPN v1998 | `nhpn` | measured first | no | recommendation |
| 1999 | 1999 | TIGER/Line 1999 (released July 2000) | `tiger-rt` | yes | yes | version code `0800` [V: the research §A.1] |
| 2000 | 2000 | `tiger2k` | `tiger-rt` | yes | yes | exists |
| 2002 | 2002 | TIGER/Line 2002 | `tiger-rt` | yes | yes | new RT layout family |
| 2003 | 2003 | TIGER/Line 2003 | `tiger-rt` | yes | yes | adds RTE |
| 2004 | 2004 major roads | NHPN v2004 | `nhpn` | measured first | no | recommendation; TIGER 2004 needs a login |
| 2005 | 2005 | TIGER/Line 2005 SE | `tiger-rt` | yes | yes | adds RTM |
| 2006 | 2006 | TIGER/Line 2006 SE | `tiger-rt` | yes | yes | exists |
| 2007–2025 | one per year | TIGER/Line Shapefiles | `tiger-shp` | yes | yes | new reader |

The kinds:

- **`tiger-rt` and `tiger-shp`** both produce the same disc format (the
  existing `meta.tiger`). They differ only in their reader.
- **`dime`** produces drawing tiles, places and address shards, with no
  routing files.
- **`nhpn`** produces drawing tiles plus routing files, but the routing files
  are only written if NHPN passes the topology measurement (see "NHPN").

### The 2000-era releases: one edition

There are three 2000-era releases on the archive:

| Release | Version code | Meaning |
|---|---|---|
| `rd_2ktiger` | `1000` | October 2000 |
| `tiger2k` | `0301` | March 2001 |
| `tgrcd108` | `0203` | February 2003 |

The version codes are [V: the research §A.1]. Reading them as `mmyy` dates is
[U: the 1997 doc calls the code `mmyy`; the research §A.2].

**Recommendation: one edition, `atlas-2000` = `tiger2k`, as today.** The
reasons:

- In Tolland, CT, all three have exactly 13,740 RT1 lines [V: the research
  §A.1]. Their md5s differ, which is consistent with code fields that changed
  (voting districts, congressional districts) and not roads [U].
- A timeline of three near-identical maps a few months apart reads as noise,
  not history.
- `tgrcd108`'s date (2003) puts it after TIGER 2002. Labelled "2003", it
  would sit beside the real 2003 release.

The project checks this before ruling: it runs the road matcher (Time
project) or a plain TLID + geometry diff across all three for CT and
Wyoming. If any of them changes more than 1% of road chains, it comes back
to the owner as a candidate edition.

### NHPN editions (recommendation)

[O] NHPN is in scope as the geometry onto which PR-511 opening years are
matched. **This document also recommends** making NHPN an edition in the
years that have no TIGER copy: 1995, 1997, 1998 and 2004. Those are four
gaps in the timeline. Without NHPN each would show only "Not available"; with
it, each shows the national major-road network.

The data vintages in DS6/DS7 are 1995, 1997, 1998, 1999, 2002, 2003, 2004,
2006, 2010, 2012, 2013 and 2015 [V: the research §D]. The vintages that
overlap TIGER years do not become editions, because TIGER is strictly richer
there.

**Cost on the timeline.** Streets vanish at 1995–1998 and at 2004 (major
roads only), then come back. That is honest: it is what survives. The card
says so: "1995: no street map survives; national major roads only." For
those years the missing-TIGER reason is the card's note, not a hatch. A year
that has an edition gets a tick, never a hatch as well. If open question 3 is
no, those four years become hatches and the Help copy changes to match. Choosing which NHPN vintages become editions is a catalog row each,
so the owner can veto this cheaply.

### The single source of truth

Today an edition id appears in four parallel lists:

1. `TIGER_EDITIONS` (`apps/atlas/editions.ts`);
2. `ROAD_SOURCES` (`data-source.ts`);
3. the package registry rows (`sdk/system/packages/internal/registry.ts`);
4. the manifest `packages` (`apps/atlas/manifest.ts`).

With about 30 editions, keeping four lists in step by hand will drift.

**Decision:** `apps/atlas/editions.ts` becomes the catalog. It exports one
frozen array of `EditionSpec`:

```ts
{ id, year, label, kind, source, datum, routable, addresses, coverage, notes }
```

The other lists are derived from it:

- `ROAD_SOURCES`, `TIGER_EDITIONS` and `isTigerEdition` are computed.
- The Atlas manifest's `packages` maps over it.
- The registry rows stay hand-written, because the registry is
  system-owned and Atlas must not be imported by it. A `bun test` fails when
  the catalog and the registry disagree, in either direction.

The missing years are a second frozen array, `MISSING_EDITIONS`
(`{ year, label, reason }`), in the same module. The timeline draws them and
Help quotes them, so the wording exists in one place.

## The timeline (Layers)

The Edition section of the Layers panel is rebuilt. Overlays, Show and
Opacity stay as the Atlas design specifies.

```text
EDITION
  ( ) Built-in highways        ( ) Detailed        (•) By year

  1790 ─────┬──┬┬──────────────╫──┬─┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬┬ 2025
                              1980 1992 …            ▲ 2003
  ┌──────────────────────────────────────────────────────────┐
  │ 2003 Edition — TIGER/Line 2003 (Census, Oct 2003)        │
  │ Streets, addresses and directions · 4.6 GB · Install     │
  │ 2002–2006 maps were re-surveyed county by county; the    │
  │ same road may move between editions.                     │
  └──────────────────────────────────────────────────────────┘
```

- **Three choices, one control.** A `Segmented` control picks Built-in
  highways, Detailed or By year. Built-in and Detailed are not years: they
  are Natural Earth today, the overview maps. Choosing By year shows the
  timeline. This replaces the current radio list.
- **The year cursor.**
  - The timeline is a horizontal year axis from 1790 (the first county year
    in Newberry [U: AHCB starts with the colonial counties]) to 2025.
  - Each road edition is a tick: solid if installed, hollow if not.
  - Missing releases are short hatched marks.
  - The cursor is an integer year.
  - Arrow keys move it one year. PageUp and PageDown jump to the previous or
    next edition. Home and End go to the ends.
  - A drag snaps to integer years.
- **The edition in effect.** The road layer shows the **latest catalog
  edition whose year is ≤ the cursor**, whether it is installed or not. If it
  is not installed, the map shows no roads and the card offers Install. If the cursor is on 1993, the card says "1993 — no
  edition that year; showing the 1992 Edition". Before 1980 there is no road
  edition: the card says "No road map before 1980", and only the overlays
  draw.
- **The card.**
  - It always describes the edition in effect: name, source and its date,
    what it supports (streets / addresses / directions, or "major roads
    only", or "city cores only, no directions"), size, Install / Update.
  - It carries one note line from the catalog (for example the
    2002–2006 realignment, or "Hawaii unshifted" for 1992).
  - When the cursor is on a missing year, the card shows that year's reason
    from `MISSING_EDITIONS`, then the edition in effect.
- **Install lives only in the card.** System-wide, Add/Remove Programs still
  lists every package, which is the existing system panel and not an Atlas
  control.
- **What is stored.** Atlas state and a `.trip` store the map choice and the
  cursor year: `{ map: "base" | "detailed" | "year", year }`. For example,
  `{ map: "year", year: 1850 }` is a valid pre-1980 state. The edition in
  effect is derived from the catalog. Existing trips and the
  `yore.atlas.edition` pref store an edition id (`atlas-1992`), which reads
  as `{ map: "year", year: 1992 }`. A trip that is written keeps `edition`
  (the edition in effect) beside `year`, so an older Atlas can still open
  it.
- **YoreLink peers.** The year is trip state. A read-only peer's
  segmented control, timeline and Play are disabled, exactly as its edition
  radios are today (`bindEnabled(trip.editable)`).
- **Scrubbing is cheap.**
  - Overlays filter by the cursor year live: the year is a tile attribute,
    filtered in the map worker with no refetch.
  - The road edition switches when the cursor **settles** (the slider's
    settle event).
  - A drag across ten editions does not mount ten discs.
- **The status bar** keeps showing the edition read-only (Atlas design).

**Scale at panel width.**
- Layers sits in the left column, which is about 290 px wide (the Atlas
  design, § Layout). On a linear 1790–2025 axis the 19 shapefile years would
  get under 8% of that width, roughly a pixel per year. That is unusable.
- **The axis is piecewise.**
  - **Before 1980** is one compressed, year-proportional band, about 25% of
    the width. Only overlays change there.
  - **1980–2025** is the rest. Each **slot** is evenly spaced: one per year
    that has an edition or a missing-release note. Years with neither (1981,
    1993, …) take no slot.
  - That is about 31 slots in about 210 px, or about 6.8 px each at the
    default width.
  - The rule: a slot is never narrower than 6 px. Below that, the tick
    labels thin to decades, and every slot still snaps under a drag and is
    reachable by keyboard.
  - The axis widens with the panel.
- The cursor's year is always printed in large type above the axis, so
  nobody has to read a tick to know where they are.
- The plan measures this in a real render at 290 px. If 6 px proves
  unusable, the fallback is two stacked rows ("before 1980" over
  "1980–2025") in the same control. It is not a second panel.

**Toolkit work (generic).** `Slider` gains closed-value marks,
`marks([{ value, tone: "solid" | "hollow" | "hatched", label? }])`, plus a
piecewise value-to-position mapping (`scale([{ from, to, share }])`). Both
renderers draw them from shared geometry. The road edition switches on the
existing `onChangeEvent`, which fires once the slider settles. A media
chapter bar or a log-scale control could use the same marks and scale. No Atlas code goes into
`sdk/gui`. If adding marks to `Slider` turns out to be awkward in Skia, the
fallback is a new toolkit `Timeline` widget under the same rules (both
renderers, recording-renderer tests). It is never an Atlas-drawn canvas,
because that would lose the slider's keyboard and accessibility contract.

## Non-routable editions (decided here)

Today a disc without routing data routes on the built-in highways, with the
line "Directions use the built-in highways" (ruling 117). On a 1980 or 1850
map that would draw modern Interstates under an old year, which the
anti-goals forbid. So:

- **TIGER discs built before routing** (`atlas-1992/2000/2006` v1) keep
  ruling 117. Their own roads are the same era as the map, and the fallback
  is temporary until they are updated.
- **Editions that will never route** (`dime`, an `nhpn` that fails its
  measurement, and any year before 1980) show no directions. The Directions
  panel shows one line from the catalog, for example "The 1980 city maps
  have no road classes, so Atlas cannot tell a freeway overpass from a
  crossing. No directions on this map." and "No road map for 1850." Stops
  stay as typed, and nothing is routed.
- **Compare with** lists only routable editions.

## Per-source build pipelines

All builds extend `scripts/atlas/build-tiger-edition.mjs` and the modules in
`scripts/atlas/tiger/`. The constraints carry over unchanged:

- no GDAL;
- tippecanoe pinned by `scripts/atlas/tippecanoe.ref`;
- strict readers that fail on a malformed record or an unknown code, never
  skipping silently;
- NAD83 on every disc;
- bounded memory;
- a `<iso>.json` beside each ISO.

### Fixed-width TIGER/Line: 1999, 2002, 2003, 2005 SE

**Reader.** The `Vintage` type grows from `1992 | 2000 | 2006` to
`1992 | 1999 | 2000 | 2002 | 2003 | 2005 | 2006`. `layouts.ts` keys its tables
by **layout family**, with per-release overrides:

| Family | Releases | Known differences |
|---|---|---|
| F92 | 1992 | file names `.F5x`; names in the NAM file |
| L99 | 1999, 2000 | RT5 52 bytes; RTC 112 |
| L02 | 2002, 2003, 2005, 2006 | RT5 56 bytes; RTC 122; RTA/RTI rebuilt; RT3 and RT9 gone |

The record lengths in this table are [V: the research §A.2, Tolland CT, the
first record of each RT]. Field positions are **not** taken from record
lengths. The research says it outright: "Equal length on one county does not
prove an equal field layout."

**Rule:** each release's layouts are transcribed from **that release's own
data dictionary**, and its fixture is tested against them. A release whose
dictionary has not been read does not build: `layouts.ts` has no entry for it,
and the reader throws on lookup.

- The 2000 doc's Appendix C covers 1990–2000 field renames [V: the research
  §A.2].
- The 2002–2005 technical documentation has **not** been retrieved [V: the
  research §A.2: Census is challenge-gated]. The first task of that phase is
  to fetch it, from UChicago's mirror of `TIGER2002/` … `tiger2005se/` if the
  PDFs are there [U].
- RT1 lost its 1990 geography in 2002, according to the 2002 readme [V: the
  research §A.2]. Whether RT1's place, cousub and coordinate columns moved is
  [U] until the dictionary is read.

**Codes.** Each release's CFCC set is collected nationally in pass 1. As
today, an unknown code fails the build with the full list.

- 1999 introduces `P` provisional roads [V: the research §A.1]. They are
  already handled by their numeric part.
- 2006's A19/A29/A39/A49, A66, A67 and A75 rulings carry over to any earlier
  L02 release that has them [U: which year introduced them].

**Datum.** Every one of these releases is NAD83 (1995 onward) [V: the
research §A.2, citing the 2000 doc's Appendix C]. `datumFor` returns NAD83
for every vintage except 1992.

**Realignment.** From 2002 to 2006, counties were moved to GPS-accurate
geometry one at a time [U: MAF/TIGER Accuracy Improvement Project]. The
discs are correct either way, but the Time project's matcher can no longer
count on 30 m between editions. See "Compare years and Drive the year".

### Shapefile TIGER/Line: 2007–2025 (the new reader)

There is no GDAL, so this needs a new reader for three formats, scoped to
exactly what TIGER uses.

- **DBF (dBase III).**
  - Header and field descriptors, then fixed-width records. Field types
    `C`, `N`, `D`, `L`, character data in Latin-1.
  - It is strict:
    - the header record count must match the file length;
    - a deleted-record flag fails the build, because TIGER has none [U];
    - an `N` field must be numeric or blank.
  - The checks for this document read real headers [V: Python header dump
    of the NAS files]:

    | File | Records | Record bytes |
    |---|---|---|
    | 2007 King County, WA `edges.dbf` | 205,779 | 240 |
    | 2009 Middlesex, CT `edges.dbf` | 24,407 | 256 |
    | 2009 Middlesex `addr.dbf` | 20,584 | 86 |
    | 2009 Middlesex `featnames.dbf` | 24,288 | 413 |

- **SHP / SHX.** Only PolyLine (type 3) is read, and only for EDGES. Any other
  shape type in EDGES fails the build. The `.shx` is not needed, because the
  records are read in order.
- **PRJ.** The only accepted value is the exact GEOGCS NAD83 string. Anything
  else fails the build. The NAD83 GEOGCS was seen in 2007 King and 2009
  Middlesex [V: `cat` of the `.prj`].
- **ZIP.** Read through `unzip`, as the RT pipeline already does.

**The layers each county needs:**

| Layer | Fields used | Checked |
|---|---|---|
| `edges` | `TLID`, `TFIDL`, `TFIDR`, `MTFCC`, `FULLNAME`, `LFROMADD`/`LTOADD`/`RFROMADD`/`RTOADD`, `ZIPL`/`ZIPR`, `ROADFLG`/`RAILFLG`, `DIVROAD`, `DECKEDROAD`, `TNIDF`/`TNIDT` | [V: 2009 Middlesex header] |
| `featnames` | `TLID`, `NAME`, `PREDIRABRV`, `PRETYPABRV`, `SUFTYPABRV`, `SUFDIRABRV`, `LINEARID`, `MTFCC`, `PAFLAG` (primary/alternate) | [V: 2007 and 2009 headers] |
| `addr` | `TLID`, `FROMHN`, `TOHN`, `SIDE`, `ZIP`, `FROMTYP`/`TOTYP` | [V: headers] |
| `faces` (DBF only) | `TFID`, `PLACEFP`, `COUSUBFP`, `STATEFP`, `COUNTYFP` | [V: 2007 King header] |
| place and cousub names | from the per-state `place` / `cousub` DBFs (`NAME`) | [U: their paths in each year's tree] |

**Schema drift is real and verified.**

- 2007 FE EDGES has **no `TNIDF`/`TNIDT` node ids** and no `PERSIST`; 2009
  has both. In 2007 the nodes are matched by coordinates, as RT is today.
  From 2008 or 2009 onward the build uses `TNID` [U: whether 2008 has them].
- 2007 FEATNAMES has no `RTTYP` [V: header]. Route kind therefore comes from
  the name parser, as it does today. If `RTTYP` turns up in later years
  [U], it is cross-checked against the parser and never trusted alone.
- Each year gets a **schema assertion**: the set of fields the reader needs,
  checked against that year's real DBF header before the first county is
  read.

**Classes (MTFCC → effective class).** MTFCC is coarser than CFCC. The 2009
Middlesex road edges break down as follows [V: Python field count of
`edges.dbf`]:

| MTFCC | Edges |
|---|---|
| S1400 | 13,808 |
| S1200 | 2,232 |
| S1740 | 1,597 |
| S1500 | 626 |
| S1100 | 382 |
| S1630 | 180 |
| S1780 | 11 |
| S1710 | 10 |
| S1640 | 10 |

That is 18,856 road edges, compared with 14,633 A* chains in 2006 (×1.29).

The proposed table (meanings [U] until transcribed from the MTFCC list in
each year's technical documentation):

| MTFCC | Effective class | Routable |
|---|---|---|
| S1100 primary road | A1 | yes |
| S1200 secondary road | A2 if the route kind is I or US, A3 otherwise | yes |
| S1400 local | A4 | yes |
| S1630 ramp | ramp | yes |
| S1640 service drive | A64 | yes |
| S1730 alley | — | no |
| S1740 private road | A4 | open question |
| S1500 4WD, S1710 walkway, S1720 stairway, S1750 internal, S1780 parking lot, S1820 bike, S1830 bridle | — | no |

S1200 lumps US and state highways together, so the A2/A3 split comes from
the name.

**Limited access on MTFCC.**

- **[U]** Not every S1100 is limited-access. The S1100 definition says
  "generally".
- The limited-access rule (ramps only, or at a freeway's end) is applied to
  S1100 as A1. The oracle on CT then shows whether at-grade S1100 roads
  strand traffic.
- 2009 has `DECKEDROAD`: 0 `Y` in Middlesex, 15,862 `N` and 8,545 blank [V:
  field count]. It cannot stand in for overpass topology.

**Addresses.**

- ADDR holds several ranges per side, mapped onto the existing `SideRange[]`.
- `FROMTYP`/`TOTYP` = `I` (7,449 of 20,584 rows in 2009 Middlesex [V])
  probably means "imputed". If it does, those ranges carry "approx." [U: the
  code list].
- Side localities come from FACES (`TFIDL`/`TFIDR` → `PLACEFP`/`COUSUBFP`).
  This is exact, and it is the only reason FACES is downloaded (see "Source
  mirror").

**One chain model.** The shapefile reader emits the same `TigerChain` that
`county.ts` produces from RT records. A chain gains an `effectiveClass`, and
its source code becomes `code` + `codeSystem: "cfcc" | "mtfcc"`, so the
statistics and the classes table can tell the two systems apart.

Everything downstream is shared: buckets, graph build, local tiles, address
shards, places, highways and the router. `meta.tiger` gains `codes:
"cfcc" | "mtfcc"`.

### GBF/DIME 1980 (`atlas-1980`)

**[O] versus first-hand evidence.** The brief describes DIME as having "no
street names". The NAS copy (ICPSR 8378, `DS0001` Abilene, TX) has them
[V: `head` of `08378-0001-Data.txt`]:

```text
S  17TH               ST    …  1901  1999  1900  1998 …
N   1ST               ST    …   701   799   700   798 …
```

The records carry street names, left and right address ranges, ZIP codes,
and node coordinates of the form `3242910` / `0997445`, which reads as
32.42910 N, 99.74450 W [V: same read; the decimal-scaling reading is U].
The research says the same [V: NARA Technical Specifications Summary].

**So this design assumes names and ranges exist.** That gives the 1980 city
maps Find for streets and address search. The owner should confirm this; see
open question 1.

**Reader.**
- Fixed 300-byte records plus CRLF: 302 bytes at NARA [V: the research §B],
  300 in the ICPSR manifest [V: `08378-manifest.txt`].
- One file per SMSA. Layout transcribed from NARA's `192.1DP.pdf` (6.2 MB)
  [U: not read yet], and the build fails until it is.
- Source: NARA's four public zips, about 275 MB [V: the research §B]. The NAS
  ICPSR copy (324 SMSAs [V: the NAS survey], fewer than NARA's 338 [V: the
  research §B]) serves as a cross-check oracle, record by record on the
  SMSAs both hold. It is never the build source, because it carries ICPSR
  terms.

**Geometry.**
- DIME segments are straight node-to-node lines with no shape points [U].
- Coordinates are converted NAD27 → NAD83 with the existing NADCON grids
  [U: DIME's datum is assumed NAD27, from its State Plane origin; check in
  the doc].
- Nodes with zero or missing coordinates [U: how often this happens] are
  counted and dropped from drawing, never placed at (0,0).

**What it supports.**
- Drawing: city cores only. The card says "338 metropolitan areas; rural
  roads were not in the 1980 files".
- Find streets and places.
- Address search. The parser is shared, and the "Not found in the 1980 map"
  wording carries over.
- **No directions.** DIME has no road class [U: confirm from the doc] and no
  freeway/ramp distinction, so the planar-topology trap cannot be avoided.
  The correctness bar forbids routing over overpasses.

### NHPN + PR-511: Interstates by year, and the NHPN editions

**NHPN reader.** NHPN ships as shapefiles inside nested zips. Names vary by
year: `SXX*.shp` per state, `NHPN*.shp`, or `nhpnlin.shp`/`nhpnnod.shp` [V:
the research §D]. It goes through the same DBF/SHP/PRJ reader. The `.prj`
check (NAD83 expected) is [U]. A projected `.prj` would need the Albers
inverse below.

**Measure before routing.** An NHPN edition gets routing files only if a
measurement on CT and Wyoming shows that:

- links meet only at real junctions, with no shared node at overpasses;
- an access-control or functional-class field exists from which A1 can be
  derived [U: the field names];
- the network is connected well enough. The bar is the Natural Earth bar in
  the Atlas design: 98% of length in the largest component.

If any of these fails, the edition draws only, and the Directions line names
the reason.

**PR-511 opening years.**
- Source: NBER `HighwayData/data/roads{1,2,3}_final.csv` and `routelog.csv`
  [V: the research §D].
- The segments are keyed by state, route and milepost, with **no geometry**.
- The opening date is `d_open` = the earliest of the 3→1, 2→1 and 3→2
  status transitions (`form500-cons.do`), with dates in MMYY [V: the research
  §D].
- The coverage end year is [U]. Hubbard's `open` field is undecoded [V: the
  research §D], so it is not used.

**Matching onto lines.** Linear referencing onto **NHPN v1995** Interstate
geometry:

1. For each state and route, chain the NHPN links into ordered paths.
2. Compute cumulative length from the state line, the direction PR-511's
   mileposts run [U: which end mileposts start from, per state].
3. Calibrate against `routelog.csv`'s per-route mileage.
4. Place each PR-511 segment by milepost, proportionally between
   calibration points.

Segments that cannot be placed are listed in the build report and not drawn:

- a route renumbered since (I-80N → I-84 [U: example]);
- a milepost past the path's end;
- a mileage that disagrees with the path length by more than 5% (a
  threshold to be measured).

Known-answer tests use a handful of segments whose opening dates are
documented outside PR-511, each with its source cited in the test [U:
which segments; chosen during the plan].

**Shown as.** The `atlas-history` overlay "Interstates by year", with the
segments open in the cursor's year drawn in Interstate red and segments under
construction as dashed. It is not an edition and is not routable. Before
1980 it is the only road-like layer, which is deliberate: the map of 1962 is
the Interstates as they existed in 1962, and nothing else.

### Historic overlays (`atlas-history`, never routable)

| Layer | Source | Year field | Projection | Notes |
|---|---|---|---|---|
| Railroads 1826–1911 | Atack `RR1826-1911Modified103123.zip` | `InOpBy` [U: name, from the page's citation note] | USA Contiguous Albers NAD83 [V: the research §G] | drawn when `InOpBy ≤ year` |
| Canals | Atack `19thC_Canals_March2017.zip` | `OPENED`, `CLOSED` [V: opened file, 155 records] | Albers | drawn when `OPENED ≤ year < CLOSED` (blank CLOSED = still open) |
| Steamboat rivers | Atack `SteamboatNavigatedRiverContigUSAprojection.zip` | none known [U] | Albers | undated: the legend says so |
| County lines | Newberry AHCB (CC0 LoC copy preferred, else `US_AtlasHCB_Counties_Gen001.zip`) | `START_DATE`/`END_DATE` [V: the research §F] | [U] | the polygon in force on 1 Jan of the cursor year |
| Former places | GNIS 2021 archive `HIST_FEATURES_20210825.txt` (168,674 rows) [V: the research §H] | none: "no ceased-to-exist date" [V] | NAD83 decimal | undated; drawn at every year with the legend "Places that no longer exist (no dates)" |

**Projection.** Atack is in Albers, so the build needs an **Albers inverse**:
pure math, with parameters parsed from `.prj`, and a known-answer test
against points read from the files. The PRJ parser accepts exactly GEOGCS
NAD83/WGS84 and Albers Conic Equal Area, and throws on anything else.

**Year filtering in the map worker.** Each feature's years are tile
attributes (`y0`, `y1`; `null` = undated). The map worker filters by the
cursor year when it draws, so scrubbing never refetches tiles. Polygons are
drawn as boundary lines only, at county scale.

**Find.** Former places join Find as a group "Former places" (class, county,
and the GNIS description from `FeatureDescriptionHistory` [V: 242,054 rows,
the research §H]). Find is the only search, so this needs no new control.

**Newberry source.** The brief says to use the CC0 Library of Congress copy
or Newberry's download. Where the LoC copy lives is [U: Zenodo snippet only,
per the research §F]. If no LoC copy can be found, the build uses Newberry's
`Gen001` (111 MB `.shp` [V]) and keeps a dated copy of the download page's
"reused for any lawful purpose" statement next to the build's source
manifest. Licences are no concern for this hobby project [O], but the
provenance is still recorded.

## Datum handling

| Source | Datum on file | On the disc |
|---|---|---|
| DIME 1980 | NAD27 [U] | NADCON → NAD83 |
| TIGER 1992 | NAD27 [V: 2000 doc §5] | NADCON → NAD83 (exists; Hawaii unshifted) |
| TIGER 1999–2006 | NAD83 [V: research §A.2] | as filed |
| TIGER 2007+ | NAD83 GEOGCS [V: every county's EDGES `.prj`, 2007–2009], except 2007 Hawaii: Old Hawaiian GEOGCS (15001, 15005, 15007, 15009) and Census's "Undefined" text (15003) [V: `.prj`-only survey, 2026-11-22] | NAD83 as filed; Old Hawaiian → NADCON's Hawaii grid → NAD83; "Undefined" read as NAD83 (its metadata: NAD83 on Oahu, local astronomic only west of 161°W, where it has no roads); any other `.prj` fails the build |
| NHPN | [U] | per `.prj`; must be NAD83 geographic or Albers |
| Atack | Albers NAD83 [V: research §G] | Albers inverse → NAD83 |
| Newberry | [U] | per `.prj` |
| GNIS | NAD83 [U: GNIS documents NAD83] | as filed |

WGS84 is treated as NAD83. The two differ by about 1–2 m, which is well under
anything drawn here [U: magnitude]. If DIME has Alaska or Hawaii SMSAs
(Anchorage, Honolulu [U]), Anchorage uses NADCON's Alaska grid, which already
exists. Honolulu stays unshifted, as 1992's Hawaii does, and shares that Help
note.

The shapefile reader picks the shift by the `.prj`'s datum, never the year
or state (`county-shp.ts` `edgesDatum`), and counts each converted county
(quirks `datum-old-hawaiian`, `prj-undefined`, per state in the build
record). Checked against NOAA NCAT at four Hawaii control points (within
NCAT's own sigma plus 0.5 m; NCAT is NADCON 5, the grid NADCON 4), and on
Kauai: 2007's Old Hawaiian roads are 437 m (median) from 2008's NAD83 ones,
30 m once shifted, against 26 m for Oahu's unshifted roads (2008's
realignment).

## Routing on each edition

| Kind | Routable | Why |
|---|---|---|
| `tiger-rt` | yes | the existing design |
| `tiger-shp` | yes, once the CT oracle passes at the existing bar | same chain model; MTFCC → class table |
| `nhpn` | only if measured (above) | topology and access unknown [U] |
| `dime` | no | no road class, so overpasses leak |
| overlays | never | not road networks, or not dated networks |

The oracle bar is not loosened for any edition. Pairs within one tile must be
identical, longer pairs within 1%. A new routable kind runs the CT oracle
from its own national build's CT slice, as 1992 and 2006 did.

## Disc sizes and the R2 budget

These are anchored on the three measured national ISOs [V: the Atlas design,
§ National builds]: 1992 4.35 GB, 2000 4.49 GB, 2006 5.92 GB (5.93 GB after
Task 18b).

| Group | Editions | Estimate per disc | Total | Basis |
|---|---|---|---|---|
| RT years | 1999, 2002, 2003, 2005 | 4.5–6 GB | 19–23 GB | between 2000 and 2006 [U] |
| Shapefile years | 2007–2025 (19) | 7–8 GB | 130–150 GB | 2009 Middlesex has 1.29× 2006's road edges [V], scaled from 2006's 5.93 GB [U]; later years [U] |
| DIME | 1980 | 0.2–0.5 GB | — | 275 MB of zips [V] [U] |
| NHPN | 4 | 0.1–0.3 GB each | ≤ 1.2 GB | DS6+DS7 1.09 GB zipped for all vintages [V] [U] |
| History | 1 | 0.2–0.6 GB | — | Atack ~20 MB, Newberry Gen001 111 MB, GNIS 5 MB [V] [U] |
| **New total** | ~29 discs | | **150–175 GB** | |

`disc-packages.md` says `pc-packages` holds about 12 GB. That figure
predates the rebuilt TIGER discs, which are 14.8 GB for the three alone, so
the real current size should be read from a bucket listing [U]. Either way,
the bucket ends up around **165–190 GB**. R2 storage at the list price ($0.015/GB-month [U:
current price]) is about $3 a month. Egress is free [U]. This is affordable,
but it is ten times the current bucket, so it is noted here.

**Upload.** Every disc over 300 MiB goes up with rclone (wrangler caps at 300
MiB). A first publish of each new package id needs `--no-check-dest`, because
R2 returns 403 on a HEAD of a missing key [V: `disc-packages.md`]. Every
`latest.json` goes up with wrangler or rclone, as today.

**Per user.** Discs install one at a time from the card. Nobody is asked to
install 30. The Setup wizard's Choose Components flow is not used for
editions.

**Size levers, if the totals are a problem** (measure first):
- a lower max zoom for shapefile years' drawing tiles (14 today);
- dropping S1740 private roads from drawing;
- delta discs (Future).

## Source mirror

The layout is unchanged:
`~/Library/Caches/pc/tiger-sources/<year>/<path as on Census>` plus
`<year>/manifest.json`, which records each file's path, bytes, sha256,
source, URL, capture and fetch date (`disc-packages.md`). Additions:

- **A `--mirror <root>` override.** The shapefile years are large:
  - Middlesex 2009's four needed layers (edges, faces, featnames, addr) total
    8.4 MB of the county's 15.8 MB [V: `ls -l` on the NAS].
  - The NAS holds 55 GB for all of 2009 and 22 GB for 2007 FE [V: the NAS
    survey].
  - Estimate: 10–25 GB per shapefile year for the needed layers, so
    200–475 GB for 2007–2025 [U].
  - That does not fit a laptop cache. The mirror root moves to an external
    volume (the NAS) for those years.
  - Step one of the shapefile phase is a sequential HEAD-sum of one year's
    needed layers on UChicago, to replace this estimate with a measurement.
- **Source order: UChicago first, Census as the oracle (recommendation).**
  - The UChicago Data Mirror is a byte-for-byte copy of Census `geo/tiger/`
    as of March 2025, served from public R2 [V: the research §A.0; one file's
    sha256 matched the local manifest].
  - Census serves a Cloudflare challenge after a burst of six parallel
    listings [V: the research §A.0].
  - UChicago lacks 2025 (and 2026) [V], so 2025 comes from Census.
  - Rules:
    1. List UChicago through its JSON API with narrow prefixes (1,000-entry
       cap, no pagination [V]).
    2. Fetch at most 4 in parallel, retrying on 17-byte throttle bodies
       [V: the research].
    3. Record `source: "uchicago"`.
    4. Afterwards, check a sample against Census sequentially (10 files a
       year, one at a time, with backoff). Any mismatch stops the year until
       a human looks.
    5. Census-only years (2025) run sequentially with sniffing (an HTML
       body where a ZIP was expected fails the fetch) and the existing
       Wayback fallback.
- **Seeding from the NAS.** `mirror.mjs --seed` already exists. The NAS
  copies of 2007 FE and 2009 seed those years: they are listed and hashed
  into the manifest, never trusted blind. King County's loose `core.31319`
  and `edges.sql` are ignored [V: the NAS survey].
- **Never construct paths.** Census mixes case across years (`TIGER2002/01_al/`
  next to `02_AK/`) [V: the research §A.0]. Every year's county list comes
  from a listing.
- **NARA, BTS ROSA P, NBER, Vanderbilt and TNM S3** are mirrored into
  `<root>/history/<source>/…` under the same manifest rules.

## Builds and workflows

- **Local first.** Each national build runs locally, as Task 18 did. CI's
  `atlas-vintage-disc.yml` gains every year in its `year` choice and a
  `source` input (`census` | `uchicago`). It stays `workflow_dispatch`-only
  with `publish: false` as the default [O].
- **The memory risk on CI.** The 2006 national build peaked at 3,639 MiB
  anon in a 4,500 MiB container [V: `disc-packages.md`]. Shapefile years have
  about 1.3× the chains [V: Middlesex], so they likely exceed the lima
  runner's cap [U]. Shapefile-year builds are local-only until a measured
  container run fits. This does not block anything, since publishing is
  manual anyway.
- **Wall time.** 2006 took 2,940 s locally [V]. Twenty-nine editions at
  roughly 1 hour each comes to a day of build time [U]. Builds are resumable
  per edition, not per county.
- **Existing discs must not change.** Refactoring the reader into layout
  families and the shared chain model must reproduce the committed CT
  fixture ISO byte-for-byte (`test-fixtures/atlas-1992-ct.iso`). The
  `<iso>.json` part sizes and stats for a statewide 1992/2000/2006 CT build
  are pinned before the refactor and compared after it. A change that moves
  them is a reviewed decision, not a side effect.
- **iso-builder auto-publish (call-out).**
  - `scripts/lib/iso-builder.ts` is in the push `paths` of `omnia-disc.yml`
    and `atlas-terrain-disc.yml`, both on `main` [V: grep of the workflow
    triggers]. Any merged change to it republishes Omnia and Atlas Terrain to
    every user. (`ci.yml` only mentions it in a comment about installing
    xorriso [V].)
  - The path given in `disc-packages.md` and in CLAUDE.md's VFS section
    (`sdk/system/files/internal/iso-builder.ts`) does not exist [V: `ls`].
  - **Rule for this project: no change to `scripts/lib/iso-builder.ts`.**
    Edition-specific needs go in `build-tiger-edition.mjs`'s own xorriso
    arguments if possible.
  - If a change there is unavoidable (for example a file over 4 GiB needing
    `-iso-level 3`, which no measured part reaches today: the largest is 2006
    `roads.pmtiles` at 2.94 GB [V]), it lands in its own PR. That PR first
    removes `scripts/lib/iso-builder.ts` from those two workflows' push
    `paths`, with the owner's approval. A push runs the workflow file at the
    pushed commit, so one PR can carry both changes safely [U: confirm the
    GitHub semantics in the plan].
  - Fix the stale path in `disc-packages.md` and CLAUDE.md in phase 0.
- **Publishing.** [O] No disc is uploaded without the owner's go-ahead at the
  time, edition by edition.

## Compare years and Drive the year

The Time project (5 in the Atlas design) is not built yet. This project
changes what it builds on.

- **Compare and Play stay within one level of detail.** NHPN routes on
  major roads only, so comparing it with TIGER would report every local
  street as "Removed". Compare with lists, and Play steps through, only
  installed routable editions of the shown edition's detail: streets (TIGER)
  or major roads (NHPN). Detail is a catalog field.
- **Compare with** lists every installed routable edition of the same detail
  except the shown one: a `Select` in Directions › Route, as the Atlas design places it. The
  matcher and the Changes rows are unchanged.
- **Drive the year moves to the timeline** (see "Superseded"). While a route
  exists, a **Play** button on the timeline steps the cursor through
  installed routable editions in year order, routing the stops on each. A
  route is cached per edition. The route worker loads one graph at a time:
  2006 resident is 75–87 MB of heap plus 105 MB of buffers, 1992 is 96 +
  285 MB [V: the Atlas design, Task 18b]. So editions are loaded and released
  in sequence, never held together.
  - Dragging the cursor does the same, one settled step at a time.
  - The Itinerary's Changes list follows the step: what changed since the
    previous routable edition.
  - The ribbon fades matched-but-changed and new/removed stretches in and
    out, as the Atlas design specifies.
- **Across formats and realignment**, the matcher's 30 m / 80% rule was set
  on CT 1992/2000/2006.
  - 2002–2006 realignment and the RT→shapefile boundary (2006→2007) may move
    geometry further [U].
  - TLID persistence from 2007 on is better (2009 has a `PERSIST` field
    [V: header]) [U: how much better].
  - The Time project measures the matcher on CT 2003→2006, 2006→2007 and
    2009→2010 before fixing thresholds per edition pair. A threshold that
    depends on the pair is a table, not a branch on the year.
- **Before 1992**, Drive the year has nothing to route. Before 1980, Play
  over overlays alone is still worth having: it animates the railroads, the
  counties and the Interstates by year. Play then runs at one year per beat
  and routes nothing.

## Superseded in the Atlas design

- **§ Additional features › Time project › Drive the year:** "a year scrubber
  in the Itinerary header (1992 ↔ 2000 ↔ 2006, only installed editions)".
  This document replaces that scrubber with the Layers timeline. A scrubber
  in the Itinerary and a timeline in Layers would be two year controls, which
  breaks the one-place rule. **Owner to confirm.**
- **§ Layers panel › Edition** "radio list of ROAD_SOURCES" becomes the
  segmented control plus the timeline.
- **Ruling 117's fallback** (route on the built-in highways) is limited to
  TIGER discs built before routing. Editions that will never route show no
  directions.

## Help copy for missing years (draft)

Help gets a section "Years Atlas does not have". The timeline card quotes
these lines from `MISSING_EDITIONS`, so they exist in one place:

> **1990.** The first TIGER/Line files. A complete copy survives only in a
> research archive that needs an account; Atlas does not use logins.
>
> **1994, 1995, 1998.** No copy of these editions can be downloaded today.
> The 1995 and 1998 years show the national major-road network instead.
>
> **1997.** The only copy online was re-packaged and corrected by a third
> party, so it is not the map the Census Bureau published. 1997 shows the
> national major-road network instead.
>
> **2004 (both editions) and 2005 First Edition.** These survive only in a
> research archive that needs an account. 2004 shows the national major-road
> network; 2005 shows the Second Edition.
>
> **Before 1980.** No street map of the country exists in a form Atlas can
> read. You see railroads, canals, county lines and the Interstates as they
> opened.
>
> **USGS topographic maps** are not included yet.

Each edition's own Help line says what it supports and what it lacks (for
example "1980 city maps: 338 metropolitan areas, no rural roads, no
directions"). Help's speeds table gains the MTFCC rows.

## Testing

- **Fixtures per release, Middlesex CT (09007).** This is the county the
  existing fixtures use, and it is in every release.
  - RT 1999, 2002, 2003, 2005: committed gzipped record files, as Task 1 did
    (about 1 MB each [U]). The tests are:
    - record counts per type;
    - one hand-checked chain per release (Cow Hill Rd, TLID 113891510, if it
      survives [U]);
    - the strict-reader failures.
  - Shapefile 2007 (King County is on the NAS, but Middlesex is fetched for
    consistency), 2009 (Middlesex on the NAS [V]), 2010, 2020 and 2025: the
    four layers' DBFs plus the edges `.shp`/`.prj`, gzipped. These are
    larger (edges 3.8 MB zipped for 2009 [V]), so commit a clipped subset
    (one town's TLIDs, the same clip for every year) and keep the full county
    for the local statewide oracle.
  - DBF/SHP/PRJ readers: hand-built tiny files for every failure path, plus
    the real headers above as known answers.
  - DIME: one small SMSA (Abilene, 7,199 records, 2.17 MB [V: `wc -c`]),
    from NARA, cross-checked against the NAS copy.
  - NHPN, Atack, Newberry and GNIS: CT clips.
- **Oracles.**
  - The router oracle runs on each new routable kind's CT statewide build:
    one RT year from the L02 family (2002), one shapefile year from before
    TNID existed (2007), one from after (2010).
  - Every other year is spot-checked with the same harness. Any miss is
    printed, as today.
  - The NHPN measurement is a test that decides `routable`.
  - The Albers inverse and NADCON for DIME have known-answer points.
- **The cross-release sanity report** (a report, not a test) lists per-state
  road-chain counts, routable counts, graph nodes and address entries across
  every edition. A jump of more than 20% between neighbouring editions is
  flagged for a human. This is how a misread layout shows up when no single
  test fails.
- **The catalog test**: catalog ↔ registry ↔ manifest agree, and every
  `MISSING_EDITIONS` year has Help copy.
- **UI.** An agent-browser run of the timeline:
  - every tick state;
  - a missing year's card;
  - pre-1980 "no road map" with the overlays drawn;
  - Install from the card;
  - keyboard stepping;
  - Play with two installed editions.

  Before/after screenshots of Layers against `main` (CLAUDE.md).

## Performance

- **Layers.** `packages()` now returns about 30 Atlas rows. The card reads
  only the edition in effect, and the ticks need only each edition's install
  state, one catalog read.
- **Scrub.** Overlay filtering by year runs in the map worker, and its cost
  is measured with `yore.atlas.perfDebug` against the Atlas design's
  budgets (draw p95 under 33 ms on TIGER at city zoom). Edition switches run
  only on settle.
- **Play.** Routing stays in the route worker. Sequential load and release
  keep the peak at one edition's footprint, at most 747 MB for 1992's worst
  plan [V: Task 18b]. Streaming `graph.bin` (the Atlas design's follow-up)
  would cut that, and lands first if Play's peak is a problem.
- **Builds.** Measure the RSS of the first shapefile year in the 4,500 MiB
  container before claiming CI can build it.

## Roadmap (recommended order)

Each phase is one plan and one PR. Every phase ships something visible.

0. **Catalog and timeline.**
   - The `EditionSpec` catalog and `MISSING_EDITIONS`.
   - Layers' segmented control and timeline (with `Slider` marks in the
     toolkit), the card, the no-road-map state and the non-routable rule.
   - Help's missing-years section.
   - Fix the stale iso-builder path in `disc-packages.md` and CLAUDE.md.

   The data is the existing 1992/2000/2006, plus hatched gaps. This is the
   foundation every later phase plugs a row into, and the place the "what is
   missing" honesty becomes visible.
1. **Fixed-width years: 1999, 2002, 2003, 2005 SE.**
   - Retrieve the 2002–2005 dictionaries.
   - Layout families, fixtures, national builds and pinned no-change builds
     of the existing three.

   This is the least new code (layouts, not readers) for four routable
   editions. It fills 1992→2006 densely and tests the catalog at seven
   editions before 29.
2. **The history disc.** Railroads, canals, steamboat rivers, county lines,
   former places, Interstates by year (NHPN v1995 + PR-511), and the Albers
   inverse.

   This is the most surprising layer for the effort, and the one that makes
   the timeline go back to 1790. It also builds the shared DBF/SHP/PRJ reader
   at small scale before phase 3 needs it at 50 M edges.
3. **Shapefile years 2007–2025.**
   - Measure the mirror size first.
   - Schema assertions per year, MTFCC classes and the CT oracle.
   - Then 2010 and 2020 first (Census years, the most recognisable), then
     the rest.

   This is the most new code and the most data. It comes after phase 2 so
   the reader is already proven.
4. **NHPN gap years: 1995, 1997, 1998, 2004.** The topology measurement
   decides whether they route.
5. **1980 city maps (DIME).** It is read from NARA, has no directions, and
   has addresses if open question 1 holds.

   It comes last only because it is self-contained and its value does not
   depend on the others. It could move up to phase 2 if the owner wants the
   1980 → 1992 jump earlier.

**Why fixed-width before shapefile.** Shapefile-first would add the most
editions fastest (19), but they are the least surprising: modern maps that
change little from year to year. They also carry the biggest risk (a new
reader, mirror size, CI memory). Fixed-width first ships four routable
editions on proven code and lets the catalog and timeline settle before 19
more rows arrive.

**Relation to Places and Time** (Atlas design projects 4 and 5, not built).
Time should follow phase 1 at the earliest, so the matcher is measured on
the realigned years. Places is independent.

## Future

- Delta discs between adjacent shapefile years.
- TIGER 2026.
- USGS historical topo rasters as a backdrop (1:250,000 is 4,502 sheets [V]).
- openICPSR editions (1990, 2004 FE/SE, 2005 FE) if logins are ever
  accepted.
- 1970 DIME, if a NARA inquiry finds one.

## Decisions on the open questions (2026-11-18)

Owner's answers:
- **Mirror location:** the NAS (`/Volumes/mediaz`, passed as `--mirror`). FACES is kept.
- **R2:** publish a subset first: the census years (2000, 2010, 2020) and the fixed-width years (1999, 2002, 2003, 2005 SE). The other shapefile years follow later. Every publish still waits for the owner's go-ahead.
- **iso-builder trigger:** approved. `scripts/lib/iso-builder.ts` comes out of the Omnia and Atlas Terrain push triggers in phase 0, so a shared ISO-tool change never republishes discs on merge.

The controller's calls, in the owner's standing direction ("leave out unless easily downloadable"; licences are no concern):
1. **1980 city maps get Find and address search** (DIME carries names and ranges). They get no directions.
2. **Drive the year moves onto the Layers timeline.** The one-place rule forbids two year controls.
3. **NHPN gap-year editions (1995, 1997, 1998, 2004): yes,** routable only if their topology measurement passes. Otherwise they are draw-only and labelled "major roads only".
4. **The 2000 era is one edition** (`tiger2k`), unless the diff shows more than 1% road change.
5. **Source order:** the UChicago R2 copy first, with Census as a sampled sha256 oracle at a gentle rate.
7. **S1740 private roads** are drawn but not routable (they may be gated).
9. **No undated NHPN arterials under earlier years.** Before 1980 only the Interstates by opening year are drawn.
