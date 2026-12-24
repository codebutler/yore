// What differs between two pictures of one canvas, so that a renderer that
// replays them draws and presents that and nothing else: a small logo that
// moves over a large screen costs the logo.
//
// The pictures are lists of steps. Those both begin with, and those both end
// with, put the same pixels in the same places; what lies between is where
// they differ, and its reach is the change. Everything outside is covered by
// the same steps in the same order, whatever they blend. A step whose reach is
// not known, and a picture with layers, which carry pixels from place to
// place, make it all of the canvas.
import { plainEqual } from "../renderer/plain-equal.ts";
import { TransformStack, type Affine } from "./layers.ts";
import {
  PATH_VERBS,
  type FontSpec,
  type PaintSpec,
  type PathSpec,
  type PictureCommand,
} from "./surfaces.ts";

/** A part of a canvas's picture, in the picture's own units. */
export interface ChangedBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** What differs between two pictures of `width` × `height`. */
export interface CanvasChange {
  readonly width: number;
  readonly height: number;
  readonly boxes: readonly ChangedBox[];
}

/** Past this many steps the pictures are not compared: it would cost what it
 *  saves. */
const MOST_STEPS = 400;
/** Past this many boxes they become one. */
const MOST_BOXES = 6;

/** How far a text reaches: its width is the renderer's own. */
export type TextWidth = (text: string, font: FontSpec | null) => number;

interface Step {
  readonly command: PictureCommand;
  readonly matrix: Affine;
  /** What it is cut to: the clips that hold for it, each where it was given. */
  readonly clips: readonly { readonly command: PictureCommand; readonly matrix: Affine }[];
}

function stepsOf(picture: readonly PictureCommand[]): Step[] | null {
  if (picture.length > MOST_STEPS) return null;
  const steps: Step[] = [];
  const transform = new TransformStack();
  let clips: Step["clips"] = [];
  const kept: Step["clips"][] = [];
  for (const command of picture) {
    switch (command.op) {
      case "save":
        transform.save();
        kept.push(clips);
        break;
      case "restore": {
        const before = kept.pop();
        if (!before) break;
        transform.restore();
        clips = before;
        break;
      }
      case "translate":
        transform.translate(...command.args);
        break;
      case "rotate":
        transform.rotate(...command.args);
        break;
      case "scale":
        transform.scale(...command.args);
        break;
      case "skew":
        transform.skew(...command.args);
        break;
      case "concat":
        transform.concat(...command.args);
        break;
      case "clipRect":
      case "clipRRect":
      case "clipPath":
        clips = [...clips, { command, matrix: transform.current }];
        break;
      case "saveLayer":
      case "beginLayer":
      case "endLayer":
      case "drawLayer":
      case "drawLayerScaled":
      case "dropLayer":
        return null;
      default:
        steps.push({ command, matrix: transform.current, clips });
    }
  }
  return steps;
}

/** The box around `x`, `y`, `width`, `height`, whichever way they go. */
function box(x: number, y: number, width: number, height: number): ChangedBox {
  return {
    left: Math.min(x, x + width),
    top: Math.min(y, y + height),
    right: Math.max(x, x + width),
    bottom: Math.max(y, y + height),
  };
}

function around(points: readonly number[]): ChangedBox | null {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i] ?? NaN;
    const y = points[i + 1] ?? NaN;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return points.length ? { left, top, right, bottom } : null;
}

/** A path's lines and boxes; null for one with a verb whose reach takes
 *  working out. Curves stay within their control points. */
function pathBox(path: PathSpec): ChangedBox | null {
  if (path.kind !== "verbs") return null;
  const { verbs } = path;
  const points: number[] = [];
  const at = (index: number) => verbs[index] ?? NaN;
  for (let i = 0; i < verbs.length; ) {
    const verb = verbs[i++];
    switch (verb) {
      case PATH_VERBS.moveTo:
      case PATH_VERBS.lineTo:
        points.push(at(i), at(i + 1));
        i += 2;
        break;
      case PATH_VERBS.quadTo:
        points.push(at(i), at(i + 1), at(i + 2), at(i + 3));
        i += 4;
        break;
      case PATH_VERBS.cubicTo:
        points.push(at(i), at(i + 1), at(i + 2), at(i + 3), at(i + 4), at(i + 5));
        i += 6;
        break;
      case PATH_VERBS.close:
        break;
      case PATH_VERBS.addRect:
      case PATH_VERBS.addOval:
        points.push(at(i), at(i + 1), at(i) + at(i + 2), at(i + 1) + at(i + 3));
        i += 4;
        break;
      case PATH_VERBS.addCircle:
        points.push(at(i) - at(i + 2), at(i + 1) - at(i + 2));
        points.push(at(i) + at(i + 2), at(i + 1) + at(i + 2));
        i += 3;
        break;
      default:
        return null;
    }
  }
  return around(points);
}

/** Where a step draws, before its paint adds to that; null: anywhere. */
function shapeOf(command: PictureCommand, width: TextWidth): ChangedBox | null {
  switch (command.op) {
    case "drawRect":
    case "drawRRect":
    case "drawOval":
    case "drawArc":
    case "drawQuad": {
      const [x, y, w, h] = command.args;
      return box(x, y, w, h);
    }
    case "drawCircle": {
      const [x, y, radius] = command.args;
      return box(x - radius, y - radius, radius * 2, radius * 2);
    }
    case "drawLine": {
      const [x0, y0, x1, y1] = command.args;
      return box(x0, y0, x1 - x0, y1 - y0);
    }
    case "drawPoints":
      return around(command.args[1]);
    case "drawPath":
      return pathBox(command.args[0]);
    case "drawPixels": {
      const [pixels, x, y, w, h] = command.args;
      return box(x, y, w ?? pixels.width, h ?? pixels.height);
    }
    case "drawText": {
      const [text, x, y, , font] = command.args;
      // Its letters may lean out of their places, and stand on `y`.
      const size = font?.size ?? 14;
      return {
        left: x - size,
        top: y - size * 1.5,
        right: x + width(text, font) + size,
        bottom: y + size,
      };
    }
    case "line":
      return box(command.x0, command.y0, command.x1 - command.x0, command.y1 - command.y0);
    case "rect":
    case "oval":
    case "rrect":
      return box(command.x, command.y, command.width, command.height);
    case "circle": {
      const { x, y, radius } = command;
      return box(x - radius, y - radius, radius * 2, radius * 2);
    }
    // Paint everywhere, a picture whose size is in its bytes, and the text
    // that stands on its top.
    default:
      return null;
  }
}

const paintsOf = (command: PictureCommand): readonly (PaintSpec | null)[] => {
  if ("paint" in command) return [command.paint];
  switch (command.op) {
    case "drawRect":
    case "drawOval":
      return [command.args[4]];
    case "drawRRect":
      return [command.args[5]];
    case "drawArc":
      return [command.args[7]];
    case "drawQuad":
      return [command.args[5], command.args[6]?.paint ?? null];
    case "drawCircle":
    case "drawText":
      return [command.args[3]];
    case "drawLine":
      return [command.args[4]];
    case "drawPoints":
      return [command.args[2]];
    case "drawPath":
      return [command.args[1]];
    case "drawPixels":
      return [command.args[5]];
    default:
      return [];
  }
};

/** Steps that draw nothing but a line, with the paint's width whatever its mode. */
const LINES: ReadonlySet<string> = new Set(["drawLine", "drawPoints", "line"]);

/** How far a paint draws past its shape: half its line and what a sharp corner
 *  adds, then its blur and its shadow (nothing is left of one at three times
 *  its sigma). */
function pastShape(paint: PaintSpec | null, isLine: boolean): number {
  if (!paint) return 0;
  const line = isLine || paint.mode === "stroke" ? Math.max(1, paint.strokeWidth) : 0;
  const corner = Math.max(2, paint.join === "miter" ? paint.miter : 1);
  let past = (line / 2) * corner;
  for (const filter of [paint.maskFilter, paint.imageFilter]) {
    if (!filter) continue;
    past += filter.sigma * 3 + 1;
    if (filter.kind === "shadow") past += Math.max(Math.abs(filter.dx), Math.abs(filter.dy));
  }
  return past;
}

/** Where a step draws on the canvas; null: anywhere. */
function reach({ command, matrix }: Step, width: TextWidth): ChangedBox | null {
  const shape = shapeOf(command, width);
  if (!shape) return null;
  let past = 0;
  for (const paint of paintsOf(command))
    past = Math.max(past, pastShape(paint, LINES.has(command.op)));
  const [a, b, c, d, e, f] = matrix;
  const corners: number[] = [];
  for (const x of [shape.left - past, shape.right + past])
    for (const y of [shape.top - past, shape.bottom + past])
      corners.push(a * x + c * y + e, b * x + d * y + f);
  const placed = around(corners);
  return placed && Object.values(placed).every(Number.isFinite) ? placed : null;
}

const merged = (a: ChangedBox, b: ChangedBox): ChangedBox => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});

/** The one box around them all. */
export function boxAround(boxes: readonly ChangedBox[]): ChangedBox | null {
  const [first, ...rest] = boxes;
  return first ? rest.reduce(merged, first) : null;
}

/** Whether both draw the same. Pixels are never compared one by one: those that
 *  came anew count as others. */
function sameStep(a: Step | undefined, b: Step | undefined): boolean {
  if (!a || !b || a.command.op !== b.command.op) return false;
  for (const op of ["drawPixels", "drawImage"] as const)
    if (a.command.op === op && b.command.op === op && a.command.args[0] !== b.command.args[0])
      return false;
  return plainEqual(a, b);
}

/** What `after` changes on a canvas of `size` that shows `before`; null: all
 *  of it, as far as can be told. */
export function pictureChange(
  before: readonly PictureCommand[],
  after: readonly PictureCommand[],
  size: { readonly width: number; readonly height: number },
  width: TextWidth,
): CanvasChange | null {
  const old = stepsOf(before);
  const now = stepsOf(after);
  if (!old || !now) return null;
  let same = 0;
  while (same < old.length && same < now.length && sameStep(old[same], now[same])) same++;
  let last = 0;
  while (
    last < old.length - same &&
    last < now.length - same &&
    sameStep(old[old.length - 1 - last], now[now.length - 1 - last])
  )
    last++;
  const boxes: ChangedBox[] = [];
  for (const step of [
    ...old.slice(same, old.length - last),
    ...now.slice(same, now.length - last),
  ]) {
    const placed = reach(step, width);
    if (!placed) return null;
    boxes.push(placed);
  }
  return joinedChange({ ...size, boxes: [] }, { width: size.width, height: size.height, boxes });
}

/** Both changes, one after the other; null: all of it. */
export function joinedChange(
  first: CanvasChange | null,
  then: CanvasChange | null,
): CanvasChange | null {
  if (!first || !then || first.width !== then.width || first.height !== then.height) return null;
  const { width, height } = then;
  let boxes = [...first.boxes, ...then.boxes];
  if (boxes.length > MOST_BOXES) {
    const one = boxAround(boxes);
    boxes = one ? [one] : [];
  }
  return { width, height, boxes };
}
