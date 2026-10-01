// What Disk Usage's view sends its chart worker (chart-worker.ts) to draw:
// plain JSON, so it crosses to the worker as a message. Pure and DOM-free.

import type { JsonValue } from "../../sdk/std/json-value.ts";
import { formatBytes, type SunburstArc, type UsageNode } from "./usage-model.ts";

/** One arc: ring, start and end angle, colour, dither density, and whether
 *  it is hovered (or under the hovered folder) or selected. */
export type ChartArc = [
  ring: number,
  a0: number,
  a1: number,
  r: number,
  g: number,
  b: number,
  density: number,
  hovered: boolean,
  selected: boolean,
];

/** A picture of the sunburst. `hub` is null when nothing is scanned. */
export type ChartFrame = {
  readonly arcs: ChartArc[];
  readonly maxDepth: number;
  /** Something is hovered, so the arcs not under it fade. */
  readonly hovering: boolean;
  readonly dark: boolean;
  readonly hub: { name: string; size: string } | null;
};

const under = (path: string, folder: string) => path === folder || path.startsWith(folder + "/");

/** The frame for these arcs around `focus`, with `hovered`/`selected` paths. */
export function chartFrame(
  arcs: readonly SunburstArc[],
  focus: UsageNode | null,
  hovered: string | null,
  selected: string | null,
  dark: boolean,
  maxDepth: number,
): ChartFrame {
  if (!focus) return { arcs: [], maxDepth, hovering: false, dark, hub: null };
  const name = focus.name || focus.path;
  return {
    arcs: arcs.map((a) => [
      a.ring,
      a.a0,
      a.a1,
      a.color[0],
      a.color[1],
      a.color[2],
      a.density,
      hovered != null && under(a.node.path, hovered),
      selected != null && selected !== focus.path && under(a.node.path, selected),
    ]),
    maxDepth,
    hovering: hovered != null,
    dark,
    hub: {
      name: name.length > 18 ? name.slice(0, 17) + "…" : name,
      size: formatBytes(focus.size),
    },
  };
}

/** Whether a message is a `ChartFrame`. */
export function isChartFrame(data: JsonValue): data is ChartFrame {
  if (typeof data !== "object" || data === null || !("arcs" in data)) return false;
  const record = data as { readonly [key: string]: JsonValue };
  return Array.isArray(record["arcs"]) && typeof record["maxDepth"] === "number";
}
