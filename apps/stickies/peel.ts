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
