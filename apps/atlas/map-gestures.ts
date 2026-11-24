// The map's gestures as pure logic: telling a trackpad from a mouse wheel,
// the zoom that keeps the point under the cursor fixed, and a two-finger
// touch pinch. Apple Maps on macOS is the model: two fingers on a trackpad
// pan (momentum included: macOS sends it as more scroll events), a pinch
// zooms continuously around the cursor, a mouse wheel zooms around the
// cursor. No rotation: the map stays north-up.

/** What the map hears of one wheel sample (the toolkit's wheel event). */
export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly unit: "pixel" | "line" | "page";
  readonly ctrl: boolean;
  readonly shift: boolean;
  /** The host knows it is a pinch (Safari's gesture events). */
  readonly pinch?: boolean;
}

/** What a wheel sample does to the map. */
export type WheelAction =
  | { readonly kind: "pan"; readonly dx: number; readonly dy: number }
  | { readonly kind: "zoom"; readonly factor: number };

/** −100 × ln(scale) is the pinch's deltaY in every browser (Chromium's
 *  ctrl-wheel, Firefox's, and the toolkit's Safari conversion), so dividing
 *  by 100 follows the fingers exactly. Raise it to make a pinch slower. */
export const PINCH_RATE = 100;
/** One pinch sample changes the scale by at most this much (a Ctrl held over
 *  a mouse wheel arrives in the same units, a whole notch at once). */
export const PINCH_MAX_STEP = 1.5;
/** One mouse-wheel notch zooms by this much (Atlas's wheel step since it
 *  had one). */
export const WHEEL_ZOOM_STEP = 1.15;
/** Samples closer than this belong to one scroll: it keeps the class its
 *  first deciding sample gave it, so a trackpad's momentum tail still pans. */
export const SESSION_GAP_MS = 250;
/** A mouse wheel notch on macOS Chrome and Safari is a whole multiple of
 *  this many pixels; a trackpad's deltas are not. */
export const MAC_WHEEL_QUANTUM = 4.000244140625;
/** A pixel-mode scroll that opens with a vertical jump this big is a wheel
 *  notch (Windows sends 100 a notch, scaled by the display; Linux 53 or
 *  120); a trackpad scroll starts small. */
export const NOTCH_MIN_PX = 50;

const isQuantum = (v: number): boolean => {
  if (v === 0 || !Number.isFinite(v)) return false;
  const n = Math.abs(v) / MAC_WHEEL_QUANTUM;
  return Math.abs(n - Math.round(n)) < 1e-6;
};

/** The class a pixel-mode scroll session settled on. */
export type WheelDevice = "trackpad" | "mouse";

/**
 * Tells a trackpad from a mouse wheel, one sample at a time. Rules, first
 * match wins:
 *
 * 1. A pinch (`pinch`, or Ctrl held — Chromium and Firefox send a trackpad
 *    pinch as a ctrl-wheel) zooms continuously around the cursor:
 *    `exp(-deltaY / PINCH_RATE)` for pixels, a notch for lines or pages.
 * 2. Line or page units are a mouse wheel (Firefox): a notch of zoom.
 * 3. Pixel units go by session (samples less than `SESSION_GAP_MS` apart).
 *    The session is a MOUSE when a sample moves one axis (vertical, or
 *    sideways with Shift) by a whole multiple of `MAC_WHEEL_QUANTUM`, or
 *    when it opens with a one-axis jump of `NOTCH_MIN_PX` or more. It is a TRACKPAD when a
 *    sample moves sideways without Shift (Shift turns a mouse wheel
 *    sideways), and otherwise. Once a session is a trackpad it stays one,
 *    so momentum is never re-read as a wheel.
 *
 * Undecidable: a smooth-scrolling mouse that sends small, vertical-only,
 * non-quantum pixel deltas reads as a trackpad, so it pans.
 */
export class WheelClassifier {
  #device: WheelDevice | null = null;
  #last = -Infinity;

  /** The class the current session settled on (null between sessions). */
  get device(): WheelDevice | null {
    return this.#device;
  }

  /** What the sample does; `t` is its time in milliseconds. */
  classify(input: WheelInput, t: number): WheelAction {
    const fresh = t - this.#last > SESSION_GAP_MS;
    this.#last = t;
    if (fresh) this.#device = null;
    const notch = (dy: number): WheelAction => ({
      kind: "zoom",
      factor: dy < 0 ? WHEEL_ZOOM_STEP : dy > 0 ? 1 / WHEEL_ZOOM_STEP : 1,
    });
    if (input.pinch || input.ctrl) {
      if (input.unit !== "pixel") return notch(input.deltaY);
      const factor = Math.exp(-input.deltaY / PINCH_RATE);
      return {
        kind: "zoom",
        factor: Math.min(PINCH_MAX_STEP, Math.max(1 / PINCH_MAX_STEP, factor)),
      };
    }
    if (input.unit !== "pixel") {
      this.#device = "mouse";
      return notch(input.deltaY || input.deltaX);
    }
    if (this.#device !== "trackpad") {
      // A wheel turns one axis: down/up, or sideways with Shift held.
      const axis =
        input.deltaX === 0 ? input.deltaY : input.deltaY === 0 && input.shift ? input.deltaX : NaN;
      if (input.deltaX !== 0 && !input.shift) this.#device = "trackpad";
      else if (isQuantum(axis)) this.#device = "mouse";
      else if (fresh && Math.abs(axis) >= NOTCH_MIN_PX) this.#device = "mouse";
      else if (this.#device === null) this.#device = "trackpad";
    }
    if (this.#device === "mouse") return notch(input.shift ? input.deltaX : input.deltaY);
    // The content follows the fingers: scrolling down moves the map up.
    return { kind: "pan", dx: -input.deltaX, dy: -input.deltaY };
  }
}

/** The map's view: the world point at the canvas centre, and pixels per
 *  world unit. */
export interface MapView {
  readonly cx: number;
  readonly cy: number;
  readonly scale: number;
}

/** The view zoomed by `factor` (clamped to `[min, max]` scale) so the world
 *  point under canvas pixel (sx, sy) stays under it. */
export function zoomAround(
  view: MapView,
  size: { readonly width: number; readonly height: number },
  sx: number,
  sy: number,
  factor: number,
  min: number,
  max: number,
): MapView {
  const wx = (sx - size.width / 2) / view.scale + view.cx;
  const wy = (sy - size.height / 2) / view.scale + view.cy;
  const scale = Math.max(min, Math.min(max, view.scale * factor));
  return {
    scale,
    cx: wx - (sx - size.width / 2) / scale,
    cy: wy - (sy - size.height / 2) / scale,
  };
}

/** Two touch points. */
export type FingerPair = readonly [readonly [number, number], readonly [number, number]];

/** One step of a two-finger pinch: zoom by `factor` around the old midpoint
 *  (`cx`, `cy`), then pan by the midpoint's movement (`dx`, `dy`), so the
 *  map under the fingers follows them. */
export function pinchStep(
  prev: FingerPair,
  next: FingerPair,
): { cx: number; cy: number; factor: number; dx: number; dy: number } {
  const mid = (p: FingerPair): [number, number] => [
    (p[0][0] + p[1][0]) / 2,
    (p[0][1] + p[1][1]) / 2,
  ];
  const span = (p: FingerPair): number => Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
  const [ax, ay] = mid(prev);
  const [bx, by] = mid(next);
  const before = span(prev);
  const after = span(next);
  return {
    cx: ax,
    cy: ay,
    factor: before > 0 && after > 0 ? after / before : 1,
    dx: bx - ax,
    dy: by - ay,
  };
}
