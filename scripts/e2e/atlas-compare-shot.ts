/**
 * Atlas Compare/Changes shots from agent-browser (design
 * 2026-11-22-atlas-time): after `atlas-street-shot.ts` installed two
 * editions and opened one, put a trip on the map and compare it with
 * another year. Import through `agent-browser eval`:
 *
 *   const s = await import('/scripts/e2e/atlas-compare-shot.ts');
 *   await s.route([[-72.6506, 41.5623, 'Middletown'], [-72.3762, 41.2918, 'Old Saybrook']]);
 *   await s.compareWith('atlas-1992');
 *
 * `route` sets the two stops as points (the same input a map click gives)
 * and presses Get Directions; `compareWith` picks the year in Compare with,
 * as the Select does. Each resolves once its answer is on the map.
 */
import type { AtlasContext } from "../../apps/atlas/context.ts";

async function atlasContext(): Promise<AtlasContext> {
  const apps = await import("../../sdk/system/apps.ts");
  const mod = (await apps.loadAppModule("atlas")) as {
    active?: () => { context: AtlasContext } | null;
  };
  const c = mod.active?.()?.context;
  if (!c) throw new Error("atlas-compare-shot: no Atlas window");
  return c;
}

const pause = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

async function until(what: string, ok: () => boolean, ms = 30000): Promise<void> {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`atlas-compare-shot: ${what} never came`);
    await pause(100);
  }
}

/** Sets the stops to these points and gets directions; resolves when the route is on the map. */
export async function route(
  points: readonly (readonly [number, number, string])[],
): Promise<string> {
  const c = await atlasContext();
  while (c.stops.stops.get().length < points.length) c.stops.add();
  const rows = c.stops.stops.get();
  points.forEach(([lon, lat, label], i) => {
    const row = rows[i];
    if (row) c.stops.setSource(row.id, { kind: "point", lon, lat, label });
  });
  await until("a ready request", () => c.directions.request.get().kind === "ready");
  c.directions.getDirections();
  await until("the route", () => (c.plan.get()?.itinerary.steps.length ?? 0) > 0);
  const it = c.plan.get()?.itinerary;
  return `${String(c.plan.get()?.editionUsed)}: ${((it?.meters ?? 0) / 1609.344).toFixed(1)} mi`;
}

/** Picks `edition` in Compare with (null: None); resolves once the Changes land. */
export async function compareWith(edition: string | null): Promise<string> {
  const c = await atlasContext();
  c.comparison.choice.set(edition);
  if (edition === null) return "none";
  await until(
    "the changes",
    () => c.comparison.changes.get() !== null || c.comparison.problem.get() !== null,
    60000,
  );
  const ch = c.comparison.changes.get();
  return ch
    ? `${String(ch.rows.length)} rows: ${ch.rows.map((r) => `${r.title}: ${r.detail}`).join(" | ")}`
    : String(c.comparison.problem.get());
}

/** Picks Changes row `i` (its stretch is overdrawn on the map). */
export async function pickChange(i: number | null): Promise<void> {
  (await atlasContext()).comparison.selected.set(i);
}

/** Brings a dock panel to the front. */
export async function showPanel(id: string): Promise<void> {
  (await atlasContext()).dock.show(id);
}

/** Sizes the Atlas window for a shot and fits the map to the route. */
export async function frame(width = 1440, height = 890): Promise<void> {
  const c = await atlasContext();
  c.window.setGeometry({ left: 8, top: 8, width, height });
  await pause(800);
  c.engine.fitRoute();
}
