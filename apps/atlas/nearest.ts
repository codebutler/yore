// The nearest road and town to a map point — the status bar's "I-80 near
// Laramie, WY". Pure and headless (bun-tested); built once from the built-in
// map's roads and towns, then asked on every (throttled) pointer move, so a
// query reads a few grid cells instead of every road.
//
// Distances are equirectangular miles (cos of the point's latitude), close
// enough at these ranges. A road farther than ROAD_MILES or a town farther
// than TOWN_MILES is not named: an atlas does not say "near Denver" in the
// middle of Kansas.

import { atIndex } from "./must.ts";
import { STATE_ABBR } from "./search-index.ts";

/** A road as us.json has it. */
export interface NearestRoadSource {
  name?: string;
  /** "I" Interstate, "US", "S" state, "O" other, "F" ferry. */
  lvl?: string;
  type?: string;
  pts: [number, number, ...number[]][];
}

/** A town as us.json `towns` has it (state is the full name). */
export interface NearestTownSource {
  name: string;
  state: string;
  lon: number;
  lat: number;
}

export interface NearestPlace {
  /** "I-80", "US-30", "CO-470", "GSP"; absent when no road is near. */
  road?: string;
  /** "Laramie, WY"; absent when no town is near. */
  town?: string;
}

export const ROAD_MILES = 10;
export const TOWN_MILES = 40;
const MILES_PER_DEGREE = 69.09;
/** Grid cell size in degrees. */
const CELL = 0.25;

const cellKey = (cx: number, cy: number): number => cx * 4096 + cy;

/** Builds the lookup. Ferries are not roads to be near. */
export function createNearest(src: {
  roads: readonly NearestRoadSource[];
  towns: readonly NearestTownSource[];
}): (lon: number, lat: number, townMiles?: number) => NearestPlace {
  const roads = src.roads.filter((r) => r.lvl !== "F" && r.type !== "Ferry Route");
  // segment list: road index, vertex index of its first end
  const segRoad: number[] = [];
  const segAt: number[] = [];
  const grid = new Map<number, number[]>();
  roads.forEach((r, ri) => {
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, ay] = atIndex(r.pts, i - 1);
      const [bx, by] = atIndex(r.pts, i);
      const seg = segRoad.length;
      segRoad.push(ri);
      segAt.push(i - 1);
      const x0 = Math.floor(Math.min(ax, bx) / CELL);
      const x1 = Math.floor(Math.max(ax, bx) / CELL);
      const y0 = Math.floor(Math.min(ay, by) / CELL);
      const y1 = Math.floor(Math.max(ay, by) / CELL);
      for (let cx = x0; cx <= x1; cx++)
        for (let cy = y0; cy <= y1; cy++) {
          const k = cellKey(cx + 2048, cy + 2048);
          const list = grid.get(k);
          if (list) list.push(seg);
          else grid.set(k, [seg]);
        }
    }
  });
  const towns = src.towns.map((t) => ({
    label: `${t.name}, ${STATE_ABBR[t.state] ?? t.state}`,
    abbr: STATE_ABBR[t.state] ?? "",
    lon: t.lon,
    lat: t.lat,
  }));

  // `townMiles` widens the town search (Infinity: the nearest town however
  // far — a stop's name must always say where it is).
  return (lon, lat, townMiles = TOWN_MILES) => {
    const kx = Math.cos((lat * Math.PI) / 180) * MILES_PER_DEGREE;
    const ky = MILES_PER_DEGREE;
    // nearest town (a few hundred: a straight scan)
    let town: (typeof towns)[number] | undefined;
    let townD = townMiles * townMiles;
    for (const t of towns) {
      const dx = (t.lon - lon) * kx;
      const dy = (t.lat - lat) * ky;
      const d = dx * dx + dy * dy;
      if (d < townD) {
        townD = d;
        town = t;
      }
    }
    // nearest road: the cells within ROAD_MILES
    const rx = Math.ceil(ROAD_MILES / kx / CELL);
    const ry = Math.ceil(ROAD_MILES / ky / CELL);
    const cx = Math.floor(lon / CELL) + 2048;
    const cy = Math.floor(lat / CELL) + 2048;
    let best = -1;
    let bestD = ROAD_MILES * ROAD_MILES;
    for (let x = cx - rx; x <= cx + rx; x++)
      for (let y = cy - ry; y <= cy + ry; y++) {
        const list = grid.get(cellKey(x, y));
        if (!list) continue;
        for (const seg of list) {
          const r = atIndex(roads, atIndex(segRoad, seg));
          const i = atIndex(segAt, seg);
          const [ax, ay] = atIndex(r.pts, i);
          const [bx, by] = atIndex(r.pts, i + 1);
          // point–segment distance in miles
          const px = (lon - ax) * kx;
          const py = (lat - ay) * ky;
          const sx = (bx - ax) * kx;
          const sy = (by - ay) * ky;
          const len = sx * sx + sy * sy;
          const t = len > 0 ? Math.max(0, Math.min(1, (px * sx + py * sy) / len)) : 0;
          const dx = px - t * sx;
          const dy = py - t * sy;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = atIndex(segRoad, seg);
          }
        }
      }
    const out: NearestPlace = {};
    if (best >= 0) {
      const label = roadLabel(atIndex(roads, best), town?.abbr ?? "");
      if (label) out.road = label;
    }
    if (town) out.town = town.label;
    return out;
  };
}

/** "I-80", "US-30", "CO-470" (state routes take the nearby town's state),
 *  or the road's name; "" for an unnamed road. */
function roadLabel(r: NearestRoadSource, abbr: string): string {
  if (!r.name || !/^\d+$/.test(r.name)) return r.name ?? "";
  if (r.lvl === "I") return `I-${r.name}`;
  if (r.lvl === "US") return `US-${r.name}`;
  if (r.lvl === "S") return abbr ? `${abbr}-${r.name}` : `State Route ${r.name}`;
  return r.name;
}

/** "I-80 near Laramie, WY", "I-80", "near Laramie, WY", or "". */
export function describePlace(p: NearestPlace): string {
  if (p.road && p.town) return `${p.road} near ${p.town}`;
  if (p.road) return p.road;
  if (p.town) return `near ${p.town}`;
  return "";
}
