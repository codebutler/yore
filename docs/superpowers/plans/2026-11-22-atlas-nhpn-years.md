# Atlas: the NHPN gap years (1995, 1997, 1998, 2004)

Phase 4 of `docs/superpowers/specs/2026-11-18-atlas-complete-the-years-design.md`
("NHPN editions", "NHPN + PR-511", "Routing on each edition", "Non-routable
editions", Roadmap item 4, Decisions 3 and 9). One PR; the publish workflow
follows it.

## Sources (checked 2026-11-22)

ROSA P `dot/54952` ("NHPN 1996–Present") has two dataset zips, served from
`ntlrepository.blob.core.windows.net/lib/80000/80000/80085/` (no robots.txt;
generic User-Agent; ROSA P's own pages refuse the agent, so its listing was
read from the Wayback Machine). Each holds one zip per NTAD release. A member
is read with an HTTP range, as the history disc reads 1995's.

| Year | Archive | Member | Vintage proof |
|---|---|---|---|
| 1995 | `NTAD_NHPN1.zip` (DS6) | `NTAD1996_SHP_Final_NHPN_1995.zip` | name; `.MET` "Version 2 Release 0", published 1996 |
| 1997 | DS6 | `NTAD1997_SHP_Final_NHPN_1997.zip` | name; `.MET` "Version 2.1", 1997 |
| 1998 | DS6 | `NTAD1999_SHP_Final_NHPN_1998.zip` | name; `.MET` "Version 2.2", 1999 |
| 2004 | `NTAD_NHPN2.zip` (DS7) | `NTAD2005_SHP_Final_NHPN_2004.zip` | name; `nhpnlin.txt` "NHPN 2004.06" |

`NTAD1998_SHP_Final_NHPN.zip` is the 1997 data republished (its link table
`NHPN_TL1.DBF` has the 1997 member's md5), so it is not a 1998 source.

Layouts (every field asserted; anything else fails the build):

- 1995: `NHPN_1996.shp/.dbf` (ID) + `NHPN_T01.DBF` (LINKID, STFIPS numeric, FCLASS, ACONTROL, TOLL, SURFACE, STATUS, SIGN1–3).
- 1997: `NHPN_1997.*` (ID) + `NHPN_TL1.DBF` (LINKID, same fields).
- 1998: `NHPN_1999.*` (ID) + `nhpn_tl1.dbf` (LINE_ID; STFIPS text; the class field is spelled `FLCASS`).
- 2004: `nhpnlin.*` alone (RECID; FIPS text; FCLASS; SIGN1–3; no ACONTROL, TOLL or SURFACE).

All `.prj` are WGS84 geographic, read as NAD83 (spec § Datum).

## Classes

- Ferry: SURFACE 3 (v2 only).
- A1 (60 mph): ACONTROL 1; or ACONTROL 0 (unknown) with FCLASS 1 or 11
  (Interstate). 2004 has no ACONTROL: FCLASS 1, 11, 12.
- A2: FCLASS 1/2/11/12/14 (an Interstate class filed without full control), or signed I or US.
- A3: FCLASS 6/7/16/17, or signed S.
- A4: anything else. An undocumented FCLASS is counted, never promoted.
- STATUS 0 (proposed / under construction) is left out and counted.

Codes on the disc are CFCC-shaped (A10, A20, A30, A40, A65) so the existing
street store, router and drawing read them unchanged. Signs become route
names ("I95" → "I-95", "U1" → "US Hwy 1", "S15" → "State Hwy 15").

## Routing: measure first

NHPN has no ramps: its interchanges are nodes. TIGER's limited-access rule
(an A1 joins other roads only through ramps or at its end) would cut every
interchange. So an NHPN edition routes only if its shared nodes are real
junctions, and is then layered with every end on one layer (a generic street
pass option, `junctions: "noded"`), stored on the disc as TIGER's layers are.

Measured per year (`scripts/atlas/nhpn/measure.ts`, recorded in `<iso>.json`):

1. Connectivity: share of km in the largest component, CT, WY and CONUS.
   Bar: 98% (the Natural Earth bar).
2. Junctions: freeway×other nodes in CT and WY, and how many have a TIGER
   1999 ramp (A63) within 300 m, against the base rate at freeway shape
   points. Misses listed with their signs and classes.
3. Nodeless crossings (overpasses kept apart), freeway×other.
4. A1 derivable: the field it comes from.
5. The CT oracle on the year's CT slice at the existing bar.

A year that fails draws only: no `routing` in its meta, `routable: false` in
the catalog, and the Directions line says why.

## App

- `editions.ts`: the disc road editions (meta.tiger discs: tiger-rt,
  tiger-shp, nhpn) route on their own disc and never fall back to the
  built-in highways; addresses stay TIGER-only.
- Catalog rows (kind `nhpn`, detail `major`, addresses false), the four
  years out of `MISSING_EDITIONS` with the reason as the card note; Layers
  rows name their source.
- Find: an NHPN disc has no towns; Find searches the built-in towns (ruling
  2's precedent).
- Registry rows, unpublished (`channel: true`, no pointer yet).

## Publish (after merge)

A workflow of its own (`atlas-nhpn-disc.yml`, heavy runner, its own
concurrency group, `cancel-in-progress: false`), fetching each member by its
pinned range and sha256, building, and uploading via rclone
`--no-check-dest`; dispatched after the vintage chain.
