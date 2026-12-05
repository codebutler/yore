// The page peel — the geometry of folding a sticky's bottom-left corner
// back toward the pointer, so the sheet can be torn off the pad.
//
// A flat page fold: the corner C is carried to the pointer P, the fold line
// is the perpendicular bisector of C–P, and the part of the page on C's side
// of that line is turned over onto the other side. `lifted` is where that
// part was (the fresh sheet underneath shows there); `flap` is the same
// region reflected across the fold (the back of the sheet being peeled).
// Pure and DOM-free, so it is bun-tested.

export interface Point {
  x: number;
  y: number;
}

export interface Peel {
  /** Where the folded part of the sheet used to lie, as a polygon. */
  lifted: Point[];
  /** The folded part, turned over across the fold line. */
  flap: Point[];
  /** The fold line's two ends on the page's edges. */
  fold: [Point, Point];
  /** Unit vector from the fold line toward the flap's tip. */
  normal: Point;
}

/** How far the resting dog-ear is folded (px along each edge). */
export const DOG_EAR = 18;
/** The dog-ear while the pointer is over it. */
export const DOG_EAR_HOVER = 26;

/** The bottom-left corner of a page `w` × `h`. */
export function corner(h: number): Point {
  return { x: 0, y: h };
}

/** The pointer position that folds the corner `size` px along each edge. */
export function restingPointer(h: number, size: number): Point {
  return { x: size, y: h - size };
}

/** Folds the page `w` × `h` so its bottom-left corner lands on `p`. Null
 *  when nothing is folded (the pointer is on the corner). */
export function peelAt(w: number, h: number, p: Point): Peel | null {
  const c = corner(h);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return null;
  const n = { x: dx / len, y: dy / len };
  const m = { x: (c.x + p.x) / 2, y: (c.y + p.y) / 2 };
  // Signed distance from the fold line; negative is the corner's side.
  const side = (q: Point) => (q.x - m.x) * n.x + (q.y - m.y) * n.y;
  const page: Point[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  const lifted: Point[] = [];
  const fold: Point[] = [];
  page.forEach((a, i) => {
    const b = page[(i + 1) % page.length] ?? a;
    const sa = side(a);
    const sb = side(b);
    if (sa <= 0) lifted.push(a);
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const t = sa / (sa - sb);
      const cut = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      lifted.push(cut);
      fold.push(cut);
    }
  });
  // The whole page is on the corner's side: the sheet is folded clean off.
  const [f0, f1] = fold;
  if (lifted.length < 3 || !f0 || !f1) return null;
  const reflect = (q: Point): Point => {
    const d = 2 * side(q);
    return { x: q.x - d * n.x, y: q.y - d * n.y };
  };
  return {
    lifted,
    flap: lifted.map(reflect),
    fold: [f0, f1],
    normal: n,
  };
}

/** Whether letting go at `p` tears the sheet off: the corner has been
 *  pulled past the page's middle, or out of the page altogether. */
export function tears(w: number, h: number, p: Point): boolean {
  if (p.x < 0 || p.y < 0 || p.x > w || p.y > h) return true;
  const c = corner(h);
  return Math.hypot(p.x - c.x, p.y - c.y) > Math.hypot(w, h) * 0.45;
}

/** An affine map [a c e; b d f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export interface Pose {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** Where `q` lands under `pose`. */
export function place(pose: Pose, q: Point): Point {
  return { x: pose.a * q.x + pose.c * q.y + pose.e, y: pose.b * q.x + pose.d * q.y + pose.f };
}

/** The whole sheet as it comes away: the page `w` × `h` (its top-left at
 *  `origin` on the desktop) turned over across the fold that carries its
 *  corner to `p`, so its back faces up. Null when nothing is folded. */
export function tornPose(h: number, p: Point, origin: Point): Pose | null {
  const c = corner(h);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return null;
  const n = { x: dx / len, y: dy / len };
  const k = 2 * (((c.x + p.x) / 2) * n.x + ((c.y + p.y) / 2) * n.y);
  // q − 2((q − m)·n)n: the reflection, then the page's place on the desktop.
  return {
    a: 1 - 2 * n.x * n.x,
    b: -2 * n.x * n.y,
    c: -2 * n.x * n.y,
    d: 1 - 2 * n.y * n.y,
    e: k * n.x + origin.x,
    f: k * n.y + origin.y,
  };
}

/** The page `w` × `h` drawn into the rectangle `to`, face up. */
export function restingPose(
  w: number,
  h: number,
  to: { x: number; y: number; w: number; h: number },
): Pose {
  return { a: to.w / w, b: 0, c: 0, d: to.h / h, e: to.x, f: to.y };
}

/** Partway (`t`, 0 to 1) from one pose to another. Between a turned-over
 *  sheet and a face-up one the sheet narrows to a line along its fold and
 *  opens again: the flip. */
export function blendPose(from: Pose, to: Pose, t: number): Pose {
  const mix = (x: number, y: number) => x + (y - x) * t;
  return {
    a: mix(from.a, to.a),
    b: mix(from.b, to.b),
    c: mix(from.c, to.c),
    d: mix(from.d, to.d),
    e: mix(from.e, to.e),
    f: mix(from.f, to.f),
  };
}

/** Whether a pose shows the sheet's back (it mirrors the page). */
export function showsBack(pose: Pose): boolean {
  return pose.a * pose.d - pose.b * pose.c < 0;
}

/** A pose's linear part as rotate · scale · rotate (radians; a negative
 *  `scaleY` is a mirror), the pieces a widget can apply one at a time.
 *  `place(pose, q)` = translate(e, f) · rotate(outer) · scale · rotate(inner). */
export interface PoseParts {
  outer: number;
  scaleX: number;
  scaleY: number;
  inner: number;
}

export function poseParts(pose: Pose): PoseParts {
  const e = (pose.a + pose.d) / 2;
  const f = (pose.a - pose.d) / 2;
  const g = (pose.b + pose.c) / 2;
  const h = (pose.b - pose.c) / 2;
  const q = Math.hypot(e, h);
  const r = Math.hypot(f, g);
  const a1 = Math.atan2(g, f);
  const a2 = Math.atan2(h, e);
  return { outer: (a2 + a1) / 2, scaleX: q + r, scaleY: q - r, inner: (a2 - a1) / 2 };
}
