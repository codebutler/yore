// What Atlas's map engine (map-canvas.ts) sends its map worker
// (map-worker.ts): one draw of the map as a list of steps, in screen pixels.
// The page keeps the datasets, the projection and the tile streaming; this
// carries only what one view of them looks like. Plain JSON, so it crosses
// to the worker as a message. Pure.

import type { JsonValue } from "../../sdk/std/json-value.ts";

/** The map's inks, theme colours the worker resolves. */
export type MapInk =
  | "land"
  | "water"
  | "road"
  | "ink"
  | "route"
  | "casing"
  | "highlight"
  | "ferry"
  | "plate"
  | "plateBorder"
  /** Measuring: the path, the radius circle and their dots and readouts. */
  | "measure"
  /** An annotation's drawn line. */
  | "note"
  /** An annotation's highlighter stroke (translucent, wide). */
  | "highlighter"
  /** The history disc's layers (history-frame.ts): railroads, canals,
   *  steamboat rivers, historic county lines, Interstates by year and
   *  former places' dots. */
  | "rail"
  | "canal"
  | "steamboat"
  | "historyCounty"
  | "interstateHistory"
  | "formerPlace"
  /** Compare's other year's route (and Play's year before), dashed. */
  | "compare"
  /** Changes along the route: a road only the newer map has, one only the
   *  older map has, the same road renamed, renumbered or reclassified. */
  | "changeNew"
  | "changeGone"
  | "changeEdit"
  | "park"
  | "parkBorder";

/** A stop flag's colour: the start, a stop between, the end. */
export type FlagTone = "start" | "mid" | "end";

/** A stop flag's shape, in pixels from the stop's point: a pole up from it
 *  and a lettered flag off the pole's top, to the right. */
export const FLAG = { pole: 24, width: 16, height: 13 } as const;

/** A highlighter stroke's width, px. */
export const HIGHLIGHTER_WIDTH = 14;
/** An annotation line's width, px. */
export const NOTE_WIDTH = 2.5;

/** How near (px) a press must be to a flag's head or foot to take it. */
export const FLAG_HIT = 10;

export const RASTER_CACHE_LIMIT = 96;

/** One step of a map draw. Points are flat x, y lists in screen pixels. */
export type MapStep =
  /** The whole canvas, filled. */
  | { readonly op: "fill"; readonly ink: MapInk }
  /** Projected raster backdrop tiles (topo quads), drawn in layer coordinates. */
  | {
      readonly op: "raster";
      readonly tiles: readonly {
        readonly key: string;
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
      }[];
      readonly alpha?: number;
    }
  /** Polygons, filled when `fill` is given and outlined in the
   *  border ink `width` wide unless `width` is 0 (no outline at all).
   *  `alpha` (0 to 1, default 1) fades fill and outline (the terrain
   *  overlay's opacity). `flat` packs batched overlay polygons (rings at
   *  vertex offsets `starts`, grouped by polygon at `polyStarts`) with
   *  `fillRule` ("evenOdd" default, or "winding"). */
  | {
      readonly op: "rings";
      readonly rings: number[][];
      readonly flat?: {
        readonly xy: number[];
        readonly starts: number[];
        readonly polyStarts?: number[];
      };
      readonly fillRule?: "evenOdd" | "winding";
      readonly fill: MapInk | null;
      readonly stroke?: MapInk;
      readonly width: number;
      readonly alpha?: number;
    }
  /** A polyline, round caps and joins; a road's pieces are separate lines.
   *  `dash` is on/off lengths in pixels (a ferry); `alpha` as for rings. */
  | {
      readonly op: "line";
      readonly lines: number[][];
      /** More pieces in one flat list (street-draw.ts FlatPieces): piece i is
       *  points starts[i] .. starts[i + 1] − 1 of xy. A street disc's roads
       *  come this way: 10⁵ pieces as arrays were slow to build and to post. */
      readonly flat?: { readonly xy: number[]; readonly starts: number[] };
      readonly ink: MapInk;
      readonly width: number;
      readonly dash?: number[];
      readonly alpha?: number;
    }
  /** Cities in view, biggest first: x, y, capital, name. The worker labels
   *  as many as fit, up to `budget`, without overlap, each on a `plate`
   *  with a 1 px `plateBorder` outline. */
  | {
      readonly op: "cities";
      readonly cities: [number, number, boolean, string][];
      /** Labels with no dot (x, y, name), placed after the cities under the
       *  same budget so a city wins a collision (former places, whose dots
       *  are a `dots` step of their own). */
      readonly labels?: [number, number, string][];
      readonly budget: number;
      readonly plate: MapInk;
      readonly plateBorder: MapInk;
    }
  /** Street-name lettering aligned along road segments at street zoom (z15+):
   *  x, y (centre in frame px), angleDeg (clockwise degrees in [-90, 90)), name. */
  | {
      readonly op: "streetLabels";
      readonly labels: [number, number, number, string][];
    }
  /** Pushpins: x, y, label (on the label plate). */
  | { readonly op: "pins"; readonly pins: [number, number, string][] }
  /** The stops' lettered flags on their poles: x, y (the pole's foot),
   *  letter, tone. */
  | { readonly op: "flags"; readonly flags: [number, number, string, FlagTone][] }
  /** Round dots (x, y) in an ink, `radius` px. */
  | {
      readonly op: "dots";
      readonly dots: [number, number][];
      readonly ink: MapInk;
      readonly radius: number;
    }
  /** Points of interest (the Places disc): x, y, and the kind's index in
   *  places/format.ts POI_KINDS, drawn with places/marks.ts. */
  | { readonly op: "pois"; readonly pois: [number, number, number][] }
  /** Businesses (the Businesses disc): x, y, and the category's index in
   *  businesses/format.ts BUSINESS_CATEGORIES, drawn with businesses/marks.ts. */
  | { readonly op: "biz"; readonly marks: [number, number, number][] }
  /** Text on a label plate: x, y is the text's left end and middle. */
  | { readonly op: "tags"; readonly tags: [number, number, string][] }
  /** The trip's annotations: lines in the note ink, highlighter strokes
   *  (`HIGHLIGHTER_WIDTH` px, translucent) under them, and text on the label
   *  plate (x, y is the text's left end and middle, as for tags). Points are
   *  flat x, y lists. */
  | {
      readonly op: "annotations";
      readonly lines: number[][];
      readonly highlights: number[][];
      readonly texts: { x: number; y: number; text: string }[];
    }
  /** The scale bar and north arrow on a plate in the lower-left corner: a
   *  bar `px` pixels long labelled `label`. */
  | { readonly op: "scale"; readonly px: number; readonly label: string }
  /** A place's callout: a ring on the point, and a box near it with a title
   *  and a detail line unless both are empty (the view's place card shows
   *  them instead). */
  | {
      readonly op: "callout";
      readonly x: number;
      readonly y: number;
      readonly title: string;
      readonly detail: string;
    };

/** How a frame's base may be kept in an offscreen layer (map-worker.ts). */
export type MapLayerSpec = {
  /** The first `steps` steps are the base: drawn into the layer, the rest
   *  drawn over it each paint. */
  readonly steps: number;
  /** What the base shows (edition, loaded tiles, overlays, layer switches,
   *  size): a layer made from a frame with another key is not used. */
  readonly key: string;
  /** The projection's scale (a layer is only good at its own). */
  readonly scale: number;
  /** The build's centre in world pixels (view centre × scale): frame point
   *  (x, y) is world pixel (x + origin.x − W/2, y + origin.y − H/2). */
  readonly origin: [number, number];
  /** What the frame holds in full, in its own pixels: x0, y0, x1, y1 (the
   *  screen and the pan margin it was built for). */
  readonly extent: [number, number, number, number];
};

/** One draw; `seq` counts the page's draws, and the worker answers each paint
 *  with the `seq` it drew. */
export type MapFrame = {
  readonly seq: number;
  readonly steps: MapStep[];
  /** Absent for a frame drawn whole each paint (an overview, a print). */
  readonly layer?: MapLayerSpec;
};

/** A pan of the last `MapFrame`: the same steps moved by `offset` (x, y
 *  screen pixels), drawn from the worker's built paths. */
export type MapShift = { readonly seq: number; readonly offset: [number, number] };

/** A zoom preview of the last `MapFrame`: scales the cached base layer and
 *  projects live overlays until a crisp rebuild settles. */
export type MapZoom = {
  readonly seq: number;
  readonly scale: number;
  readonly origin: [number, number];
  readonly scaleBar?: { readonly px: number; readonly label: string };
};

/** Drawn over the last frame, in screen pixels, until the next overlay (an
 *  empty list clears it): a drag's preview. Pans do not move it. */
export type MapOverlay = { readonly overlay: MapStep[] };

/** Let every kept layer go before the next paint (a fresh picture); with
 *  `keepAnchor`, draw the next one where the shown one was anchored. */
export type MapDropLayers = { readonly dropLayers: true; readonly keepAnchor?: boolean };

/** Raster tile image payloads transferred ahead of any `raster` step referencing them. */
export type MapRasterTiles = {
  readonly rasterTiles: readonly { readonly key: string; readonly base64: string }[];
};

/** Whether a message is a `MapRasterTiles` payload. */
export function isMapRasterTiles(data: JsonValue): data is MapRasterTiles {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  return Array.isArray((data as { readonly [key: string]: JsonValue })["rasterTiles"]);
}

/** Whether a message is a `MapDropLayers`. */
export function isDropLayers(data: JsonValue): data is MapDropLayers {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  return (data as { readonly [key: string]: JsonValue })["dropLayers"] === true;
}

/** Whether a message is a `MapZoom`. */
export function isMapZoom(data: JsonValue): data is MapZoom {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  const o = data as { readonly [key: string]: JsonValue };
  return (
    typeof o["seq"] === "number" &&
    typeof o["scale"] === "number" &&
    Array.isArray(o["origin"]) &&
    o["origin"].length === 2 &&
    typeof o["origin"][0] === "number" &&
    typeof o["origin"][1] === "number"
  );
}

/** Whether a message is a `MapOverlay`. */
export function isMapOverlay(data: JsonValue): data is MapOverlay {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  return Array.isArray((data as { readonly [key: string]: JsonValue })["overlay"]);
}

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

/** Axis-aligned bounding box `[x, y, width, height]` of a rotated label centred at `(cx, cy)`. */
export function rotatedBox(
  cx: number,
  cy: number,
  w: number,
  h: number,
  angleDeg: number,
): [number, number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const bw = w * c + h * s;
  const bh = w * s + h * c;
  return [cx - bw / 2, cy - bh / 2, bw, bh];
}
