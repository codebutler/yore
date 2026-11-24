// scripts/atlas/time/compare-route.ts
// Routes one trip on two street discs and prints the Changes rows, as
// Compare with shows them (design 2026-11-22-atlas-time): the real path —
// planTiger's runs, the match readers, changesBetween — outside the browser.
//
//   bun scripts/atlas/time/compare-route.ts <shown.iso> <other.iso> \
//     [lon,lat lon,lat …]   (default: Middletown → Old Saybrook, CT)

import { readFileSync } from "node:fs";
import { editionById } from "../../../apps/atlas/catalog.ts";
import { changesBetween, openMatchReader } from "../../../apps/atlas/match-store.ts";
import type { PlanRequest } from "../../../apps/atlas/route-plan.ts";
import { openTigerSource, planTiger } from "../../../apps/atlas/tiger/plan.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import { tigerFilesFromIso } from "../tiger/iso-files.ts";

const [shownIso, otherIso, ...pts] = process.argv.slice(2);
if (!shownIso || !otherIso)
  throw new Error("usage: compare-route.ts shown.iso other.iso [lon,lat …]");
const stops = (pts.length ? pts : ["-72.6506,41.5623", "-72.3762,41.2918"]).map((p) => {
  const [lon, lat] = p.split(",").map(Number);
  return { lon: lon ?? 0, lat: lat ?? 0 };
});

async function side(iso: string) {
  const files = await tigerFilesFromIso(new Uint8Array(readFileSync(iso)));
  const src = await openTigerSource(files);
  const req: PlanRequest = {
    edition: `atlas-${String(files.year)}`,
    stops,
    options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
    trip: DEFAULT_TRIP,
    roundTrip: false,
    departDate: 0,
  };
  const t0 = performance.now();
  const res = await planTiger(src, { states: [], cities: [] }, req);
  const planMs = performance.now() - t0;
  const survey = editionById(req.edition)?.survey ?? "original";
  return { files, res, planMs, survey, reader: await openMatchReader(files) };
}

const S = await side(shownIso);
const O = await side(otherIso);
for (const x of [S, O])
  console.log(
    `${String(x.files.year)}: ${(x.res.itinerary.meters / 1609.344).toFixed(1)} mi, ${(x.res.itinerary.seconds / 60).toFixed(0)} min, ${String(x.res.runs?.length ?? 0)} runs, plan ${x.planMs.toFixed(0)} ms`,
  );
const t0 = performance.now();
const c = await changesBetween(
  { year: S.files.year, survey: S.survey, runs: S.res.runs ?? [], reader: S.reader },
  { year: O.files.year, survey: O.survey, runs: O.res.runs ?? [], reader: O.reader },
);
console.log(
  `changes in ${(performance.now() - t0).toFixed(0)} ms, ${String(c.rows.length)} rows, rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`,
);
if (c.note) console.log(`note: ${c.note}`);
for (const r of c.rows)
  console.log(`  ${(r.at / 1609.344).toFixed(1).padStart(5)} mi  ${r.title}: ${r.detail}`);
