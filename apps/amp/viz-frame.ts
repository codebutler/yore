// What Amp's driver sends its visualizer worker (viz-worker.ts): each
// display frame's analyser reading, already reduced to what the mode draws.
// Plain JSON, so it crosses to the worker as a message. Pure.

import type { JsonValue } from "../../sdk/std/json-value.ts";

/** One frame of the visualizer, or `clear` (a mode switch or a stop). */
export type VizFrame =
  | {
      /** The waveform across the canvas, or around a ring. */
      readonly mode: "wave" | "circle";
      /** Time-domain samples, 0–255 (128 is silence). */
      readonly samples: number[];
    }
  | {
      readonly mode: "bars";
      /** Each bar's level, 0–1. */
      readonly levels: number[];
      /** Each bar's falling peak cap, 0–1, or -1 when it sits on the bar. */
      readonly peaks: number[];
    }
  | { readonly mode: "clear" };

/** Whether a message is a `VizFrame`. */
export function isVizFrame(data: JsonValue): data is VizFrame {
  if (typeof data !== "object" || data === null || !("mode" in data)) return false;
  const mode = (data as { readonly [key: string]: JsonValue })["mode"];
  return mode === "wave" || mode === "circle" || mode === "bars" || mode === "clear";
}

/** A frame's waveform as points, in a `width`×`height` canvas. */
export function wavePoints(
  mode: "wave" | "circle",
  samples: readonly number[],
  width: number,
  height: number,
): number[] {
  const points: number[] = [];
  if (mode === "circle") {
    const cx = width / 2;
    const cy = height / 2;
    const baseR = Math.min(width, height) * 0.1;
    const ampR = Math.min(width, height) * 0.18;
    samples.forEach((s, i) => {
      const theta = (i / samples.length) * Math.PI * 2;
      const r = baseR + ((s - 128) / 128) * ampR;
      points.push(cx + Math.cos(theta) * r, cy + Math.sin(theta) * r);
    });
  } else {
    samples.forEach((s, i) => {
      points.push((i / (samples.length - 1)) * width, (1 - s / 255) * height);
    });
  }
  return points;
}
