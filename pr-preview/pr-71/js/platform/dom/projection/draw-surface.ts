// Draw-surface projection (DOM target) — the frozen 2D drawing surface a Canvas
// `draw` callback receives, built off a host CanvasRenderingContext2D. It carries
// NO `.canvas` property, so a draw callback cannot walk
// `ctx.canvas.ownerDocument.defaultView` to reach the host realm. Used by both
// the windowed Canvas primitive and the pc-os/canvas + pc-os/visual facades, so
// the same sanitization path covers every app kind. HOST realm.
import type { DrawSurface } from "/js/ui/types.ts";

// Safe 2D drawing methods + props forwarded to app `draw` callbacks (the
// DrawSurface op set). The raw CanvasRenderingContext2D is NEVER handed over:
// `ctx.canvas` is the live host <canvas> and `.ownerDocument.defaultView` is the
// host realm — a full sandbox escape. (The DOM backend uses a 2D context; a Skia
// backend keeps the same DrawSurface shape.)
const CANVAS_METHODS = [
  "save", "restore", "scale", "rotate", "translate", "transform", "setTransform", "resetTransform",
  "clearRect", "fillRect", "strokeRect", "beginPath", "closePath", "moveTo", "lineTo",
  "bezierCurveTo", "quadraticCurveTo", "arc", "arcTo", "ellipse", "rect", "roundRect",
  "fill", "stroke", "clip", "isPointInPath", "isPointInStroke",
  "fillText", "strokeText", "measureText",
  "createLinearGradient", "createRadialGradient", "createConicGradient",
  "getImageData", "putImageData", "createImageData", "setLineDash", "getLineDash",
] as const;
const CANVAS_PROPS = [
  "fillStyle", "strokeStyle", "lineWidth", "lineCap", "lineJoin", "miterLimit", "lineDashOffset",
  "font", "textAlign", "textBaseline", "direction", "globalAlpha", "globalCompositeOperation",
  "shadowBlur", "shadowColor", "shadowOffsetX", "shadowOffsetY", "imageSmoothingEnabled",
] as const;

/**
 * Build a frozen {@link DrawSurface} from a host `CanvasRenderingContext2D`.
 *
 * The returned object exposes only the safe subset of 2D drawing methods and
 * properties (CANVAS_METHODS + CANVAS_PROPS). It carries NO `.canvas` property,
 * so a draw callback cannot walk `ctx.canvas.ownerDocument.defaultView` to reach
 * the host realm.
 */
export function makeDrawSurface(ctx: CanvasRenderingContext2D): DrawSurface {
  const surface: Record<string, unknown> = {};
  for (const m of CANVAS_METHODS) {
    // Reflect.get retrieves the method by name without requiring an index
    // signature on CanvasRenderingContext2D. The value is callable (checked
    // below) and is bound to `ctx` via Reflect.apply so `this` is correct.
    const fn: unknown = Reflect.get(ctx, m);
    if (typeof fn === "function") {
      // typeof narrows fn to Function; Reflect.apply accepts Function as its
      // first argument, so no cast is needed here.
      surface[m] = (...args: unknown[]) => Reflect.apply(fn, ctx, args);
    }
  }
  for (const p of CANVAS_PROPS) {
    Object.defineProperty(surface, p, {
      enumerable: true,
      get: () => Reflect.get(ctx, p),
      set: (v: unknown) => { Reflect.set(ctx, p, v); },
    });
  }
  // The runtime object carries exactly the DrawSurface op set (CANVAS_METHODS +
  // CANVAS_PROPS); the structural Record<string, unknown> build is opaque to TS,
  // so assert the concrete surface type (via unknown) at the one construction site.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return Object.freeze(surface) as unknown as DrawSurface;
}
