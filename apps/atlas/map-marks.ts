// What the map marks on a plan and where a press lands on it: the stops'
// lettered flags, which stop row a flag stands for, where a via stop dragged
// off the route line goes in the stop list, and the label a map point gets
// when it becomes a stop. Pure and headless (map-marks.test.ts); the engine
// (map-canvas.ts) and the right-click menu (map-menu.ts) use it.

import type { Itinerary } from "./itinerary.ts";
import type { NearestPlace } from "./nearest.ts";
import { stopLetters } from "./ribbon.ts";
import type { Stop } from "./stops.ts";
import { formatCoords } from "./store.ts";

/** A stop's flag on the map. */
export interface StopMarker {
  lon: number;
  lat: number;
  letter: string;
  /** The Directions letters' colours: the start green, the end red, between amber. */
  tone: "start" | "mid" | "end";
  /** The itinerary step the flag stands at. */
  step: number;
  /** Which resolved stop row the flag is: the n-th row with a place. A round
   *  trip's return is the start's row (0). */
  row: number;
}

/** The flags of a plan: one per stop row (`stopLetters`), none at an
 *  overnight restart. */
export function stopMarkers(it: Itinerary): StopMarker[] {
  const letters = stopLetters(it);
  const keys = [...letters.keys()];
  const out: StopMarker[] = [];
  keys.forEach((i, n) => {
    const s = it.steps[i]!;
    // The start stands where its first drive begins; a stop or the arrival
    // carries the stop's own point.
    const at = s.kind === "depart" ? s.path[0] : s.path.at(-1);
    if (!at) return;
    const back = it.roundTrip === true && n === keys.length - 1 && n > 0;
    out.push({
      lon: at[0],
      lat: at[1],
      letter: letters.get(i)!,
      tone: n === 0 ? "start" : n === keys.length - 1 ? "end" : "mid",
      step: i,
      row: back ? 0 : n,
    });
  });
  return out;
}

/** A flag's shape, in pixels from the stop's point: a pole up from it and a
 *  lettered flag off the pole's top, to the right. */
export const FLAG = { pole: 24, width: 16, height: 13 } as const;

/** How near (px) a press must be to a flag's head or foot to take it. */
export const FLAG_HIT = 10;

/** The flag a press at (x, y) takes, nearest first, or null. Flags drawn
 *  later sit on top, so ties go to the later one. */
export function hitMarker(
  markers: readonly StopMarker[],
  project: (lon: number, lat: number) => [number, number],
  x: number,
  y: number,
  tol = FLAG_HIT,
): number | null {
  let best: number | null = null;
  let bestD = tol;
  markers.forEach((m, i) => {
    const [px, py] = project(m.lon, m.lat);
    const head = Math.hypot(x - (px + FLAG.width / 2), y - (py - FLAG.pole + FLAG.height / 2));
    const foot = Math.hypot(x - px, y - py);
    const d = Math.min(head, foot);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** The id of the n-th row that has a place (a flag's `row`). */
export function rowIdAt(rows: readonly Stop[], row: number): string | null {
  return rows.filter((r) => r.resolved)[row]?.id ?? null;
}

/** Where in the stop list a via stop dragged off `step`'s line goes: just
 *  before the stop that ends that stretch. On a round trip's way home that
 *  stop is the start again, so the via goes at the end of the list. */
export function viaInsertIndex(
  rows: readonly Stop[],
  markers: readonly StopMarker[],
  step: number,
): number {
  const next = markers.findIndex((m) => m.step > step);
  const marker = markers[next];
  if (!marker || (next === markers.length - 1 && marker.row === 0 && next > 0)) return rows.length;
  const id = rowIdAt(rows, marker.row);
  const at = id ? rows.findIndex((r) => r.id === id) : -1;
  return at < 0 ? rows.length : at;
}

/** A map point's name as a stop: "near Laramie, WY", else the road, else its
 *  coordinates. */
export function pointLabel(place: NearestPlace, lon: number, lat: number): string {
  if (place.town) return `near ${place.town}`;
  if (place.road) return place.road;
  return formatCoords(lon, lat);
}
