// PictureBox drawing — the graphics methods a Wrench PictureBox declares, and
// each call as the toolkit's DrawCall value (sdk/gui/internal/drawing.ts is
// the reducer; the toolkit PictureBox draws with it, and the headless test
// runner replays the same calls through it). Pure, bun-tested.

import { Color } from "../../../gui/toolkit.ts";
import type { DrawCall, Pen } from "../../../gui/internal/drawing.ts";
import { colorText } from "./appearance.ts";
import { method } from "../../bindings/define.ts";
import { t } from "../../bindings/types.ts";
import { COLOR as COLOR_VALUE, OPTIONAL_COLOR } from "../model/color.ts";
import type { PropValue } from "./types.ts";

const COLOR = OPTIONAL_COLOR;

/** The graphics methods, as a PictureBox's descriptor declares them. A
 *  colour left out is ForeColor. */
export const DRAWING_METHODS = {
  cls: method({}, t.void, "Clears everything drawn; CurrentX/CurrentY go to 0, 0."),
  line: method(
    { x1: t.num, y1: t.num, x2: t.num, y2: t.num, color: COLOR },
    t.void,
    "Draws a line in ForeColor (or the colour given, a Color value), DrawWidth wide.",
  ),
  box: method(
    { x: t.num, y: t.num, width: t.num, height: t.num },
    t.void,
    "Draws a rectangle's outline in ForeColor.",
  ),
  fillBox: method(
    { x: t.num, y: t.num, width: t.num, height: t.num, color: COLOR_VALUE },
    t.void,
    "Fills a rectangle with the colour given.",
  ),
  circle: method(
    { x: t.num, y: t.num, radius: t.num, color: COLOR },
    t.void,
    "Draws a circle's outline around (x, y) in ForeColor (or the colour given).",
  ),
  fillCircle: method(
    { x: t.num, y: t.num, radius: t.num, color: COLOR_VALUE },
    t.void,
    "Fills a circle with the colour given.",
  ),
  pset: method(
    { x: t.num, y: t.num, color: COLOR },
    t.void,
    "Sets one pixel to ForeColor (or the colour given).",
  ),
  print: method(
    { text: t.text },
    t.void,
    "Writes text at CurrentX, CurrentY; the next print goes on the line below.",
  ),
} as const;

/** A graphics call's colour argument: a Color value (its fields or its
 *  text), or undefined for the pen's. */
function color(value: unknown, method: string): Color | undefined {
  if (value === undefined || value === null) return undefined;
  const text = colorText(value);
  const parsed = text === null ? null : Color.parse(text);
  if (parsed) return parsed;
  throw new Error(`${method}: the colour must be a Color, such as Color.red or Color.accent.`);
}

const num = (value: unknown): number => (typeof value === "number" ? value : Number(value));

/** One graphics method call (its name and arguments in declared order) as
 *  the toolkit's DrawCall. */
export function drawCallOf(name: string, args: readonly unknown[]): DrawCall {
  const n = (i: number) => num(args[i]);
  switch (name) {
    case "cls":
      return { kind: "clear" };
    case "line":
      return { kind: "line", x1: n(0), y1: n(1), x2: n(2), y2: n(3), color: color(args[4], name) };
    case "box":
    case "fillBox":
      return {
        kind: name,
        x: n(0),
        y: n(1),
        width: n(2),
        height: n(3),
        color: color(args[4], name),
      };
    case "circle":
    case "fillCircle":
      return { kind: name, x: n(0), y: n(1), radius: n(2), color: color(args[3], name) };
    case "pset":
      return { kind: "point", x: n(0), y: n(1), color: color(args[2], name) };
    case "print":
      return {
        kind: "text",
        text: args[0] === undefined || args[0] === null ? "" : String(args[0]),
      };
    default:
      throw new Error(`PictureBox has no method ${name}.`);
  }
}

/** The pen a PictureBox's current values describe. */
export function penOf(values: Readonly<Record<string, PropValue>>): Pen {
  const width = Number(values.drawWidth);
  const size = Number(values.fontSize);
  return {
    color: typeof values.foreColor === "string" ? Color.parse(values.foreColor) : null,
    width: Number.isFinite(width) ? width : 1,
    textSize: Number.isFinite(size) ? size : 14,
  };
}
