# Atlas: Time — the road matcher, Compare years and Changes

Status: rulings for project 5 of the Atlas design
(`2026-11-11-atlas-directions-design.md` § Comparing years, § Time project),
as amended by `2026-11-18-atlas-complete-the-years-design.md` § Compare years
and Drive the year. Written 2026-11-22. The owner asked for autonomous work,
so each open choice is settled here as a ruling with its reason.

## What ships

- **The road matcher** (`apps/atlas/road-match.ts`), measured on Middlesex
  County, CT across 1992–2025 (§ Measured).
- **Compare with** in Directions › Route: the trip routed on a second
  installed year. The summary gains a row for it and the difference, the map
  draws its route dashed under the shown one, and the Itinerary gains a
  **Changes** list.
- **Changes follow Play.** While Play drives the timeline, the Changes list
  says what changed since the year before, and that year's route is the
  dashed one.

## Rulings

1. **No TLIDs at run time.** No published disc stores a TLID: a street
   disc's chain ids are its own (`graph3.ts`, `street-routing.ts`), and the
   street pass keeps TLIDs only for test fixtures (`keepTlids`). The matcher
   therefore matches on geometry alone. The Atlas design's "share a TLID"
   clause cannot apply. TLIDs are the ground truth for the measurement
   (§ Measured), never an input.
2. **Names never decide a match.** A stretch of road is the same road when
   another edition's chains lie along it. Its name, route and class only say
   what kind of change it is. A renamed street with unchanged geometry must
   match, and does (as Renamed). A name-gated match could never report a
   rename.
3. **Route stretches are matched by coverage, not chain against chain.**
   Chains split and merge between years, so one year's chain is often two in
   the next. A route stretch is sampled every 10 m. A sample is covered when
   some chain of the other edition lies within the tolerance and heads the
   same way, within 35° in either direction. Covered and uncovered runs
   shorter than 120 m are folded into their neighbours, so a crossing street
   or a redrawn bend never makes a row. The chain-against-chain form,
   covered along 80% of the chain, is what the measurement scores.
4. **The tolerance is a table keyed by survey, not by year.** The catalog
   gains `survey`: `original` (1992–2000), `resurveyed` (2002–2008, the
   years in which the Census Bureau may have re-surveyed a county; a ruling
   for the table, not a measurement), and `realigned`
   (2009 on). Two editions of one survey other than `resurveyed` match within
   30 m. Every other pair matches within 60 m (`SURVEY_RULES`). The 60 m
   figure comes from § Measured.
5. **A pair across surveys says so.** The Changes list then carries a note:
   the maps were surveyed differently, so a road may sit up to 60 m apart,
   and a few rows may be the survey rather than the road. Hiding that would
   be guessing.
6. **Renamed compares a folded name.** Identities are compared without
   spaces and without "No 1" suffixes. In the measurement, the most common
   "renames" of a shared TLID were spellings of one name: "Schoolhouse Road"
   and "School House Rd", "Ingham Hill Rd No 1" and "Ingham Hill Rd". Real
   respellings (Gleenwood Ter → Glenwood Ter) are what the map says, and
   stay. A road whose route set changed is **Renumbered**: CT 17A became
   17 Alt; West St became CT 372. An unnamed stretch is never renamed.
7. **Reclassified means limited-access gained or lost.** In the measurement,
   1,103 of 7,782 shared TLIDs changed class between 1992 and 2006, nearly
   all A2 ↔ A3 ↔ A4. That is coding drift between releases. The interesting
   change, a road upgraded to a freeway, is the A1 boundary, so only that is
   reported. Ramps never count.
8. **Honest row titles.** A stretch with no counterpart is titled "Not on
   the 1992 map" or "Gone from the 2006 map", not "Not built yet" or
   "Removed". TIGER added roads that already existed, and dropped some by
   correction. The data shows what a map holds, not when a road was built.
   The row kinds keep the design's names in code (`missing`).
9. **Different way.** The two routes are compared with each other at the
   same tolerance. A stretch where they part for at least 250 m, with no
   data change inside, is one "Different way" row: each map's miles,
   estimated minutes, and main road. Where a data change explains the
   divergence, the change rows stand alone.
10. **Order.** Rows follow the shown route. A row on the other route is
    placed where that route left the shown one.
11. **Compare is a view, like Play.** The choice is not stored in the trip
    (no `.trip` field, no edit, no YoreLink traffic). It lists installed,
    current, routable editions of the shown edition's detail, except the
    shown one (complete-the-years § Compare years). A read-only peer may
    compare. Comparing writes nothing.
12. **One graph at a time.** The route worker already keeps one TIGER disc
    open (`tigerSource` drops the others), so routing the compared year lets
    the shown one go, and the shown one reloads on its next plan. Matching
    needs only the other edition's `streets.bin`: the worker opens a **match
    store** (the street store and its tile reader, no graph) per edition,
    keeps at most two, and drops them with the edition. All matching runs in
    the route worker, in a lane of its own ("changes"), superseded like
    plans.
13. **Play's Changes.** Each Play step compares its route with the step
    before (the first step with the year Play started from). That year's
    route is the dashed one. When Play stops, the Changes list goes back to
    the Compare choice, or empties.
14. **Selecting a Changes row** highlights its stretch on the map (white
    core, as a step) and fits the map to it on double-click.
15. **Short gaps across surveys are the survey.** Across surveys, a
    stretch that matches nothing but has the same road matched on both sides
    is read as matched when it is shorter than 650 m. A Reclassified row
    needs 400 m. A Different way whose two sides run on one road (two
    carriageways, another ramp) is dropped. On Middletown → New Haven,
    1992 against 2020, I-91 came back "missing" in four pieces of 0.1–0.4 mi.
    Each was flanked by I-91 matched, and the 1992 route was missing at the
    same places. Those rows were the re-survey, not the road.
16. **Fades (follow-up PR).** Each row carries its span (`at`, `to`) and a
    tone: new (green), gone (red), changed (accent), different. The ribbon
    recolours its band along the shown route's rows, because a stripe beside
    the band hid under the shields. It draws a tick on the miles side for the
    other route's rows. The map tints the same stretches over the route line.
    When the answer changes, both fade the old rows out and the new ones in,
    350 ms each way on the ribbon (its painter worker, animating only while
    it fades) and five redraws on the map, so a Play step never shows two
    years' rows at once. Compare on the Natural Earth editions has no
    counterpart, because they are not years.

## Measured

`scripts/atlas/time/measure-matcher.ts` scores the matcher chain by chain
on Middlesex County, CT. The record years go through the real street pass
and are decoded as the route worker reads them (quantised, simplified),
with TLIDs restored from the pass's map. The shapefile years are the Haddam
clips, read raw. A record year compared with a clip is clipped to the same
box. **Recall** is the share of chains whose TLID is also in the other year
that the matcher calls the same road. **Pairing** is the share of those
matches whose best covering chain carries that TLID.

| Pair (A → B) | Chains ≥ 20 m | TLID shared | Recall | Pairing |
|---|---:|---:|---:|---:|
| 1992 → 2000 | 11,861 | 7,997 | 99.9% | 99.9% |
| 2000 → 1992 | 12,718 | 7,996 | 99.9% | 99.9% |
| 1992 → 2006 | 11,861 | 7,782 | 99.9% | 99.9% |
| 2006 → 1992 | 12,637 | 7,782 | 99.9% | 99.9% |
| 2002 → 2003 | 12,633 | 12,610 | 100.0% | 100.0% |
| 2003 → 2006 | 12,637 | 12,635 | 100.0% | 100.0% |
| 2006 → 2007 (Haddam) | 986 | 697 | 100.0% | 99.9% |
| 2007 → 2009, 30 m | 711 | 586 | 84.6% | 90.1% |
| 2007 → 2009, 60 m | 711 | 586 | 93.3% | 88.8% |
| 2009 → 2007, 60 m | 1,027 | 566 | 91.9% | 91.7% |
| 2009 → 2010 | 1,027 | 854 | 100.0% | 100.0% |
| 2010 → 2020 | 1,040 | 915 | 99.7% | 100.0% |
| 2020 → 2025 | 991 | 971 | 100.0% | 100.0% |

- **The realignment in Middlesex County fell between the 2007 and 2009
  files**, not in 2002–2006. A shared TLID moved 17 m at the median, 32 m at
  the 80th percentile and 115 m at the 95th. Every other pair moved under
  4 m at the 99th percentile. That gap is why ruling 4 needs a survey
  field: nationally the re-survey ran county by county from 2002 to 2008.
- **60 m, not wider.** 90 m raised 2007 → 2009 recall to 95.6%, but parallel
  streets in a city grid lie 60–100 m apart. 60 m stays under that spacing.
- **A missing shared TLID is not a clean negative** during a re-survey, so
  no specificity is claimed. Of 1992's 4,079 chains whose TLID is gone by
  2006, the matcher found a road for 2,712. Most carry the same name:
  re-split chains. 1,367 have no road within 30 m.
- **The published discs agree.** `measure-discs.ts` reads two national
  discs inside a Middlesex box (no TLIDs there, only coverage). 1992 → 2006
  covered 86.4% at 30 m, and the fixture's 88.5%. 2006 → 2010 covered 71.8%
  at 30 m and 89.0% at 60 m. 2010 → 2020 covered 93.6% at 30 m.

### On real trips

`scripts/atlas/time/compare-route.ts` routes one trip on two street discs
and prints the rows. It uses the committed CT 1992 disc and CT 2006 and 2020
discs built with `build-tiger-edition.mjs --states 09 --source uchicago`.
Planning takes about 250 ms per year. Matching takes 90–130 ms, in the worker.

- **Middletown → Old Saybrook, 2006 against 1992:** 3 rows. CT 9 is
  limited-access on the 2006 map and not on the 1992 one (22 mi). The
  files cannot say whether the road or its coding changed, which is why
  the row names the maps and not a construction date (ruling 8). Washington St is filed under CT 66 in 1992 and CT 17 in
  2006.
- **Middletown → New Haven, 2020 against 1992:** 7 rows. They include a
  Different way (2.2 mi by I-91 against 1.4 mi by E Main St), I-691 filed
  as CT 66 in 1992, and I-91 north of New Haven, 0.4 mi, not on the 1992
  map.

## Help

Help's Directions section gains Compare with and Changes, with rulings 5, 7
and 8 in plain words.
