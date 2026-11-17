import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// What a recorded Canvas frame drew, as a test asks about it: its
// rectangles, circles, text and lines, how many paths, and which text covers
// a point. Pure: plain values over a RecordingSurface's PainterCommands
// (sdk/platform/drawing/recording-surface.ts). Coordinates are as the Paint
// handler passed them: a translate, scale or clip around a call is not
// applied.

import type { PainterCommand } from "../../../platform/drawing/recording-surface.ts";

/** The size text is measured at when its Painter call gave no font (as a
 *  RecordingSurface measures it). */
const DEFAULT_TEXT_SIZE = 16;

export interface FrameQueries {
  /** Every drawRect and drawRoundRect, in order. */
  readonly rects: {
    x: number;
    y: number;
    width: number;
    height: number;
    color: string;
    stroke: boolean;
  }[];
  readonly circles: { x: number; y: number; radius: number; color: string }[];
  readonly texts: { text: string; x: number; y: number; size: number; color: string }[];
  readonly lines: { x0: number; y0: number; x1: number; y1: number; color: string }[];
  /** How many paths were drawn. */
  readonly paths: number;
  /** The text drawn last over (x, y), by a RecordingSurface's metric: half
   *  its size wide per character, four fifths of its size tall above its
   *  baseline. Null when none covers it. */
  textAt(x: number, y: number): string | null;
}

export function frameQueries(commands: readonly PainterCommand[]): FrameQueries {
  const rects: FrameQueries["rects"] = [];
  const circles: FrameQueries["circles"] = [];
  const texts: FrameQueries["texts"] = [];
  const lines: FrameQueries["lines"] = [];
  let paths = 0;
  for (const c of commands) {
    switch (c.op) {
      case "drawRect":
      case "drawRoundRect":
        rects.push({
          x: c.x,
          y: c.y,
          width: c.width,
          height: c.height,
          color: c.paint.color,
          stroke: c.paint.mode === "stroke",
        });
        break;
      case "drawCircle":
        circles.push({ x: c.x, y: c.y, radius: c.radius, color: c.paint.color });
        break;
      case "drawText":
        texts.push({
          text: c.text,
          x: c.x,
          y: c.y,
          size: c.font?.size ?? DEFAULT_TEXT_SIZE,
          color: c.paint.color,
        });
        break;
      case "drawLine":
        lines.push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, color: c.paint.color });
        break;
      case "drawPath":
        paths++;
        break;
    }
  }
  return {
    rects,
    circles,
    texts,
    lines,
    paths,
    textAt(x, y) {
      for (let i = texts.length - 1; i >= 0; i--) {
        const t = checkedInvariant(texts[i], "required texts[i]");
        const width = t.text.length * t.size * 0.5;
        if (x >= t.x && x <= t.x + width && y >= t.y - t.size * 0.8 && y <= t.y) return t.text;
      }
      return null;
    },
  };
}
