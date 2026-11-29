// Cord geometry (F16 § 8.1, § 8.3): where a cord's ends sit, the catenary a
// static cord hangs in (reduced motion, and F16.7 before the physics), and
// where its label rides. A leaf with no imports: the cords painter worker
// (cords-worker.ts) runs on it, so nothing here may reach the designer.

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where a cord's ends sit (§ 8.1): the target end on the midpoint of the
 *  bound control's edge facing the source; the source end on the source's
 *  facing edge — or a chip's top centre. Rects are in the layer's frame. */
export function anchorsOf(
  target: Rect,
  source: Rect,
  sourceIsChip: boolean,
): { readonly from: Point; readonly to: Point } {
  const from = sourceIsChip
    ? { x: source.x + source.width / 2, y: source.y }
    : facingEdge(source, target);
  const to = facingEdge(target, sourceIsChip ? { ...source, height: 0 } : source);
  return { from, to };
}

/** The midpoint of `rect`'s edge that faces `other` (the larger offset
 *  between centres picks the axis). */
function facingEdge(rect: Rect, other: Rect): Point {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const ox = other.x + other.width / 2;
  const oy = other.y + other.height / 2;
  if (Math.abs(ox - cx) > Math.abs(oy - cy))
    return ox > cx ? { x: rect.x + rect.width, y: cy } : { x: rect.x, y: cy };
  return oy > cy ? { x: cx, y: rect.y + rect.height } : { x: cx, y: rect.y };
}

/** How many segments a cord of chord length L hangs in (§ 8.3). */
export function segmentsFor(length: number): number {
  return Math.max(8, Math.min(24, Math.round(length / 14)));
}

/** A cord's rest length: the chord plus `slack` (at least 20 px more). */
export function restLength(length: number, slack = 0.12): number {
  return Math.max(length * (1 + slack), length + 20);
}

/**
 * The catenary `y = a·cosh(x/a)` a cord of rest length `restLength(L, slack)`
 * hangs in between `from` and `to`, as `segments + 1` points, `from` first.
 * Gravity is +y (down the screen). A near-vertical chord has no catenary and
 * hangs straight.
 */
export function catenary(from: Point, to: Point, slack = 0.12, segments?: number): Point[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const chord = Math.hypot(dx, dy);
  const n = segments ?? segmentsFor(chord);
  const length = restLength(chord, slack);
  const d = Math.abs(dx);
  const k = Math.sqrt(Math.max(length * length - dy * dy, 0));
  if (d < 0.5 || k < 1e-6) {
    const out: Point[] = [];
    for (let i = 0; i <= n; i++) out.push({ x: from.x + (dx * i) / n, y: from.y + (dy * i) / n });
    return out;
  }
  // 2a·sinh(d / 2a) = k: the left side falls as a grows, from ∞ at a → 0
  // to d at a → ∞ (and k > d whenever there is slack), so bisection on a.
  let lo = 1e-3;
  let hi = 1e6;
  for (let i = 0; i < 80; i++) {
    const a = (lo + hi) / 2;
    if (2 * a * Math.sinh(d / (2 * a)) > k) lo = a;
    else hi = a;
  }
  const a = (lo + hi) / 2;
  const x0 = Math.min(from.x, to.x);
  const y0 = from.x <= to.x ? from.y : to.y;
  const h = from.x <= to.x ? dy : -dy;
  // On the screen +y is down, so the cord is y = c − a·cosh((x − xv)/a):
  // its vertex is its lowest point. Then h = −2a·sinh(u)·sinh(d/2a) and
  // length = 2a·cosh(u)·sinh(d/2a) give the vertex: u = −atanh(h/length).
  const u = -Math.atanh(Math.max(-0.999999, Math.min(0.999999, h / length)));
  const xv = x0 + d / 2 - a * u;
  const c = y0 + a * Math.cosh((x0 - xv) / a);
  const out: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const x = x0 + (d * i) / n;
    out.push({ x, y: c - a * Math.cosh((x - xv) / a) });
  }
  if (from.x > to.x) out.reverse();
  // The ends are the anchors exactly (the solve is to 1e-3).
  out[0] = from;
  out[n] = to;
  return out;
}

/** The length of a polyline. */
export function polylineLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++)
    total += Math.hypot(
      cordValueAt(points, i).x - cordValueAt(points, i - 1).x,
      cordValueAt(points, i).y - cordValueAt(points, i - 1).y,
    );
  return total;
}

/** Where a cord's label rides (§ 8.1): the point half way along it. */
export function labelPoint(points: readonly Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return cordValueAt(points, 0);
  const half = polylineLength(points) / 2;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = cordValueAt(points, i - 1);
    const b = cordValueAt(points, i);
    const step = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + step >= half) {
      const t = step === 0 ? 0 : (half - walked) / step;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += step;
  }
  return cordValueAt(points, points.length - 1);
}

/** Past this many cords a form draws them for the selection only (§ 8.1). */
export const CORD_CAP = 300;

/** Cord point and coordinate tables are dense; preserve each indexed read once. */
function cordValueAt<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError("Cord table index is missing");
  return value;
}
