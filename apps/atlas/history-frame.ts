// history-frame.ts — the history disc's half of one map draw: the history
// source's view (history-source.ts) filtered for the year and projected to
// screen steps the map engine (map-canvas.ts) slots into its frame. The
// engine decides only where the steps go: `under` after water and before
// roads, `over` after roads, `dots` and `labels` after the cities. Pure.

import type { MapStep } from "./map-frame.ts";
import { HISTORY_STROKES } from "./map-inks.ts";
import type { HistoryView } from "./history-source.ts";
import { historyPlan, historyState, type HistoryLayer } from "./history/format.ts";
import { atIndex } from "./must.ts";

export interface HistoryFrameInput {
  view: HistoryView | null;
  /** The timeline's year, or null when the map is not By year. */
  year: number | null;
  on: ReadonlySet<HistoryLayer | "places">;
  project: (lon: number, lat: number) => [number, number];
  z: number;
}

export interface HistoryFrame {
  under: MapStep[];
  over: MapStep[];
  dots: MapStep[];
  labels: { x: number; y: number; name: string }[];
  /** Historic county lines draw: the base map's modern ones must not. */
  hideBaseCounties: boolean;
  /** Lines in the view, and lines drawn this year (the debug log's numbers). */
  counts: { linesIn: number; linesDrawn: number };
}

const UNDER = ["rail", "canal", "steamboat", "county"] as const;

function empty(): HistoryFrame {
  return {
    under: [],
    over: [],
    dots: [],
    labels: [],
    hideBaseCounties: false,
    counts: { linesIn: 0, linesDrawn: 0 },
  };
}

/** Line i of a batch (points starts[i] .. starts[i + 1]) as a flat screen x, y list. */
function projectLine(
  coords: Int32Array,
  starts: Uint32Array,
  i: number,
  proj: HistoryFrameInput["project"],
  out: number[][],
): void {
  const a = atIndex(starts, i);
  const b = atIndex(starts, i + 1);
  if (b - a < 2) return;
  const line: number[] = [];
  for (let p = a; p < b; p++) {
    const [x, y] = proj(atIndex(coords, 2 * p) / 1e6, atIndex(coords, 2 * p + 1) / 1e6);
    line.push(x, y);
  }
  out.push(line);
}

export function historyFrame(i: HistoryFrameInput): HistoryFrame {
  const f = empty();
  if (i.year === null || i.view === null) return f;
  for (const b of i.view.lines) f.counts.linesIn += b.starts.length - 1;
  const lines: Record<HistoryLayer, number[][]> = {
    rail: [],
    canal: [],
    steamboat: [],
    county: [],
    interstate: [],
    shinkansen: [],
    station: [],
  };
  const building: number[][] = [];
  // The zoom plan the worker was asked with (historyPlan): a layer below its
  // zoom, or switched off, draws nothing at once, before the next answer.
  const plan = historyPlan(i.z, i.on);
  const shown = new Set<HistoryLayer>(plan.layers);
  // The year filter and the projection in one walk over each batch (a
  // batch's open lines, then its building ones), with no copy of the kept
  // lines: a scrub rebuilds this every year change, and at national zoom the
  // view holds ~50,000 lines.
  const year = i.year;
  for (const b of i.view.lines) {
    if (!shown.has(b.layer)) continue;
    const open = lines[b.layer];
    const built: number[][] = b.layer === "interstate" ? building : [];
    const n = b.starts.length - 1;
    for (let k = 0; k < n; k++) {
      const st = historyState(
        atIndex(b.from, k),
        atIndex(b.until, k),
        atIndex(b.building, k),
        year,
      );
      if (st === null) continue;
      f.counts.linesDrawn++;
      projectLine(b.coords, b.starts, k, i.project, st === "open" ? open : built);
    }
    if (built !== building) for (const l of built) open.push(l);
  }
  const S = HISTORY_STROKES;
  for (const layer of UNDER) {
    const list = lines[layer];
    if (list.length === 0) continue;
    if (layer === "county") {
      f.hideBaseCounties = true;
      f.under.push({ op: "line", lines: list, ink: "historyCounty", width: S.historyCounty.width });
    } else if (layer === "canal")
      f.under.push({
        op: "line",
        lines: list,
        ink: "canal",
        width: S.canal.width,
        dash: [...S.canal.dash],
      });
    else f.under.push({ op: "line", lines: list, ink: layer, width: S[layer].width });
  }
  if (lines.interstate.length > 0)
    f.over.push({
      op: "line",
      lines: lines.interstate,
      ink: "interstateHistory",
      width: S.interstateOpen.width,
    });
  if (lines.shinkansen.length)
    f.over.push({ op: "line", lines: lines.shinkansen, ink: "rail", width: 2.5 });
  if (lines.station.length)
    f.dots.push({
      op: "dots",
      dots: lines.station.map((line) => [atIndex(line, 0), atIndex(line, 1)]),
      ink: "rail",
      radius: 2,
    });
  if (building.length > 0)
    f.over.push({
      op: "line",
      lines: building,
      ink: "interstateHistory",
      width: S.interstateBuilding.width,
      dash: [...S.interstateBuilding.dash],
    });
  if (plan.placeDots && i.view.places.length > 0) {
    const dots: [number, number][] = [];
    for (const p of i.view.places) {
      const [x, y] = i.project(p.lon, p.lat);
      dots.push([x, y]);
      if (plan.placeLabels) f.labels.push({ x, y, name: p.name });
    }
    f.dots.push({ op: "dots", dots, ink: "formerPlace", radius: S.formerPlace.radius });
  }
  return f;
}
