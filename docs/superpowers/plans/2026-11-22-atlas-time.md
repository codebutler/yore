# Atlas Time — implementation plan

Design: `docs/superpowers/specs/2026-11-22-atlas-time-design.md` (its rulings
are numbered there and cited here). Executed in one session, task by task.

## Task 1 — catalog `survey`

- `EditionSpec.survey: Survey` (`original` 1992–2000, `resurveyed`
  2002–2008, `realigned` 2009 on), set in the `tigerRt`/`tigerShp` rows from
  a table by year in the catalog itself (the catalog is the one place years
  become facts).
- Test: every edition has a survey; 2006/2007 `resurveyed`, 2009 `realigned`.

## Task 2 — the matcher (`apps/atlas/road-match.ts`)

- `sampleLine`, `ChainIndex.nearest` (grid, heading gate), `matchChain`,
  `sampleStatus` (rulings 2, 6, 7), `runStretches` + `smooth` (ruling 3),
  `SURVEY_RULES`/`rulesFor`/`acrossSurveys` (ruling 4).
- Known-answer tests (constructed): a re-surveyed Main St 15 m off matches;
  a new bypass does not; a renamed street on the same line is Renamed; a
  route change is Renumbered; A3 → A4 is not Reclassified, A2 → A1 is; a
  parallel street 80 m away does not match at 30 m or 60 m; a crossing
  street covers no run; "School House Rd" is not a rename of "Schoolhouse
  Road".
- Real-data test: CT 1992 → 2006 through the street pass, recall on shared
  TLIDs ≥ 99%.

## Task 3 — measurement scripts

- `scripts/atlas/time/measure-matcher.ts` (TLID-scored, fixtures) and
  `measure-discs.ts` (national discs, coverage). Numbers into the design.

## Task 4 — route runs

- `apps/atlas/route-runs.ts`: `routeRuns(net, legs, snaps)` → `RouteRun[]`
  (µdeg line, metres, seconds, name, cls, identity), consecutive pieces of
  one road merged. `planTiger` attaches `runs` to its `PlanResult`.
- Test on the CT 1992 fixture: runs' metres sum to the itinerary's.

## Task 5 — Changes (`apps/atlas/route-changes.ts`)

- `compareRoutes({ shown, other, shownIndex, otherIndex, rules, across })`
  → `RouteChanges { rows, note }`; rows `missing` (both directions),
  `renamed`, `renumbered`, `reclassified`, `different` (ruling 9), in shown
  route order (ruling 10), each with a highlight path.
- `corridorTiles(runs)`: the tiles a route's samples touch, ± one.
- Tests with constructed runs and indexes.

## Task 6 — worker and client

- Route worker: `matchStores` (ruling 12) and `{ id, type: "changes", req }`.
- Client: `changes(req, lane = "changes")`, waiting for both editions' data.
- Test through route-client's fake worker.

## Task 7 — the comparison controller (`apps/atlas/compare.ts`)

- Pure: `compareChoices(playable, detail, shown)`; `createComparison(deps)`
  with `choice` (Compare with), `other` (its plan), `changes`, `selected`,
  Play's step tracking (ruling 13). Fake client under bun test.

## Task 8 — UI

- Directions › Route: a `Select` "Compare with"; the summary's second row
  and difference.
- Itinerary: a Changes list under the table (shown when there are rows);
  a row selects its stretch.
- Map: `setComparePlan` (dashed, faint) and `setChangeHighlight`.
- Help: Compare with and Changes.

## Task 9 — verification and wrap-up

- agent-browser, DOM and `?renderer=skia`: two CT discs installed (the
  committed 1992 fixture and a CT 2006 street disc built from the fixture
  records into the scratchpad), Compare with 1992, Changes, Play.
- Before/after screenshots against origin/main; four gates; blog; PR.
