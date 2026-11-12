// What Atlas's map engine (map-canvas.ts) sends its map worker
// (map-worker.ts): one draw of the map as a list of steps, in screen pixels.
// The page keeps the datasets, the projection and the tile streaming; this
// carries only what one view of them looks like. Plain JSON, so it crosses
// to the worker as a message. Pure.

import type { JsonValue } from "../../sdk/std/json-value.ts";

/** The map's inks, theme colours the worker resolves. */
export type MapInk = "land" | "water" | "road" | "ink" | "route" | "highlight" | "ferry";

/** One step of a map draw. Points are flat x, y lists in screen pixels. */
export type MapStep =
  /** The whole canvas, filled. */
  | { readonly op: "fill"; readonly ink: MapInk }
  /** Polygons (even-odd), filled when `fill` is given and outlined in the
   *  border ink `width` wide unless `width` is 0 (no outline at all).
   *  `alpha` (0 to 1, default 1) fades fill and outline (the terrain
   *  overlay's opacity). */
  | {
      readonly op: "rings";
      readonly rings: number[][];
      readonly fill: MapInk | null;
      readonly width: number;
      readonly alpha?: number;
    }
  /** A polyline, round caps and joins; a road's pieces are separate lines.
   *  `dash` is on/off lengths in pixels (a ferry); `alpha` as for rings. */
  | {
      readonly op: "line";
      readonly lines: number[][];
      readonly ink: MapInk;
      readonly width: number;
      readonly dash?: number[];
      readonly alpha?: number;
    }
  /** Cities in view, biggest first: x, y, capital, name. The worker labels
   *  as many as fit, up to `budget`, without overlap. */
  | {
      readonly op: "cities";
      readonly cities: [number, number, boolean, string][];
      readonly budget: number;
    }
  /** Pushpins: x, y, label. */
  | { readonly op: "pins"; readonly pins: [number, number, string][] }
  /** The route's start (A) and end (B), x y each. */
  | { readonly op: "endpoints"; readonly points: [number, number][] };

/** One draw; `seq` counts the page's draws, and the worker answers each paint
 *  with the `seq` it drew. */
export type MapFrame = { readonly seq: number; readonly steps: MapStep[] };

/** A pan of the last `MapFrame`: the same steps moved by `offset` (x, y
 *  screen pixels), drawn from the worker's built paths. */
export type MapShift = { readonly seq: number; readonly offset: [number, number] };

/** Whether a message is a `MapShift`. */
export function isMapShift(data: JsonValue): data is MapShift {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  const offset = (data as { readonly [key: string]: JsonValue })["offset"];
  return Array.isArray(offset) && offset.length === 2 && offset.every((v) => typeof v === "number");
}

/** Whether a message is a `MapFrame`. */
export function isMapFrame(data: JsonValue): data is MapFrame {
  if (typeof data !== "object" || data === null || !("steps" in data)) return false;
  return Array.isArray((data as { readonly [key: string]: JsonValue })["steps"]);
}

/** Whether two label boxes, x y width height, overlap. */
export function boxesOverlap(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
}
