// Disk Usage model — pure, DOM-free logic for the analyzer: the scanned
// tree shape, byte/date formatting, the flattened tree-table rows, and the
// sunburst ring layout + hit test. No vfs / DOM imports so it stays
// bun-testable (usage-model.test.ts).

export interface UsageNode {
  path: string;
  name: string;
  isFolder: boolean;
  /** Cumulative bytes (own payload + all descendants). */
  size: number;
  /** Cumulative descendant entry count (files + folders). 0 for files. */
  items: number;
  modifiedAt: number | null;
  /** Children sorted by size descending. Empty for files. */
  children: UsageNode[];
}

// ── formatting ───────────────────────────────────────────────────────

export function formatBytes(n: number): string {
  if (!n) return "0 B";
  if (n < 1024) return String(n) + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

/** Baobab-style relative age: "Today", "Yesterday", "N days", else a date. */
export function formatAge(ts: number | null, nowMs: number): string {
  if (!ts) return "—";
  const days = Math.floor((nowMs - ts) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 60) return String(days) + " days";
  return new Date(ts).toLocaleDateString();
}

// ── tree-table rows ──────────────────────────────────────────────────

export interface UsageRow {
  node: UsageNode;
  depth: number;
  /** Share of the PARENT's cumulative size, 0..1 (1 for the root row). */
  frac: number;
  expandable: boolean;
  expanded: boolean;
}

/** Flatten the tree into visible table rows: the root, then — depth-first —
 *  the children of every expanded folder. Children are already size-sorted. */
export function flattenVisible(root: UsageNode, expanded: ReadonlySet<string>): UsageRow[] {
  const out: UsageRow[] = [];
  const walk = (node: UsageNode, depth: number, frac: number): void => {
    const expandable = node.children.length > 0;
    const isOpen = expandable && expanded.has(node.path);
    out.push({ node, depth, frac, expandable, expanded: isOpen });
    if (!isOpen) return;
    for (const c of node.children) {
      walk(c, depth + 1, node.size > 0 ? c.size / node.size : 0);
    }
  };
  walk(root, 0, 1);
  return out;
}

/** Depth-first lookup of the node at `path` within `node`'s subtree, or null.
 *  Descends only into the child whose path prefixes `path`. */
export function findNode(node: UsageNode, path: string): UsageNode | null {
  if (node.path === path) return node;
  for (const c of node.children) {
    if (path === c.path || path.startsWith(c.path + "/")) return findNode(c, path);
  }
  return null;
}

/** Every ancestor path of `path` under `rootPath` (excluding path itself) —
 *  the set to expand so a row is revealed. Paths are plain "/a/b/c". */
export function ancestorPaths(path: string, rootPath: string): string[] {
  const out: string[] = [];
  let p = path;
  while (p.length > rootPath.length) {
    const cut = p.lastIndexOf("/");
    p = cut <= 0 ? "/" : p.slice(0, cut);
    if (p.length < rootPath.length) break;
    out.unshift(p);
  }
  return out;
}

// ── sunburst layout ──────────────────────────────────────────────────

export interface SunburstArc {
  node: UsageNode;
  /** Ring index, 1-based (1 = innermost ring around the hub). */
  ring: number;
  /** Start/end angle in radians (0 = 12 o'clock, clockwise). */
  a0: number;
  a1: number;
  color: readonly [number, number, number];
  /** Ordered-dither coverage of `color` over the surface, 0..1. */
  density: number;
}

/** Dither coverage per ring: dense near the hub, airier outward — depth is
 *  encoded by halftone density instead of the old lightness ramp. */
export function ringDensity(ring: number): number {
  return Math.max(0.3, 0.85 - (ring - 1) * 0.14);
}

export interface SunburstOpts {
  maxDepth?: number;
  /** Arcs narrower than this (radians) are dropped — sub-pixel slivers. */
  minAngle?: number;
  dark?: boolean;
}

// Rainbow-by-angle like Baobab: a segment's hue follows its mid-angle around
// the circle. Tone stays fixed per mode — ring depth is carried by the
// dither density (ringDensity), not a lightness ramp.
function arcColor(
  a0: number,
  a1: number,
  _ring: number,
  dark: boolean,
): readonly [number, number, number] {
  const hue = Math.round((((a0 + a1) / 2 / (Math.PI * 2)) * 360) % 360);
  const saturation = 0.62;
  const lightness = dark ? 0.62 : 0.42;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = hue / 60;
  const secondary = chroma * (1 - Math.abs((sector % 2) - 1));
  const [red, green, blue] =
    sector < 1
      ? [chroma, secondary, 0]
      : sector < 2
        ? [secondary, chroma, 0]
        : sector < 3
          ? [0, chroma, secondary]
          : sector < 4
            ? [0, secondary, chroma]
            : sector < 5
              ? [secondary, 0, chroma]
              : [chroma, 0, secondary];
  const match = lightness - chroma / 2;
  return [
    Math.round((red + match) * 255),
    Math.round((green + match) * 255),
    Math.round((blue + match) * 255),
  ];
}

/** Lay the focus node's subtree out as rings of arcs. The focus itself is the
 *  hub (not an arc); its children make ring 1, grandchildren ring 2, … */
export function layoutSunburst(focus: UsageNode, opts: SunburstOpts = {}): SunburstArc[] {
  const maxDepth = opts.maxDepth ?? 5;
  const minAngle = opts.minAngle ?? 0.005;
  const dark = opts.dark ?? false;
  const TAU = Math.PI * 2;
  const arcs: SunburstArc[] = [];
  const walk = (node: UsageNode, ring: number, a0: number, a1: number): void => {
    if (ring > maxDepth || node.size <= 0) return;
    let at = a0;
    const span = a1 - a0;
    for (const c of node.children) {
      const sweep = (c.size / node.size) * span;
      const c0 = at;
      const c1 = at + sweep;
      at = c1;
      if (sweep < minAngle) continue;
      arcs.push({
        node: c,
        ring,
        a0: c0,
        a1: c1,
        color: arcColor(c0, c1, ring, dark),
        density: ringDensity(ring),
      });
      if (c.children.length) walk(c, ring + 1, c0, c1);
    }
  };
  walk(focus, 1, 0, TAU);
  return arcs;
}

export interface SunburstGeom {
  cx: number;
  cy: number;
  /** Hub radius (the "617.6 MB" circle). */
  r0: number;
  /** Radial thickness of each ring. */
  ringW: number;
  maxDepth: number;
}

/** Fit the sunburst into a w×h box. */
export function sunburstGeom(w: number, h: number, maxDepth = 5): SunburstGeom {
  const r = Math.max(10, Math.min(w, h) / 2 - 8);
  const r0 = Math.max(24, r * 0.22);
  return { cx: w / 2, cy: h / 2, r0, ringW: (r - r0) / maxDepth, maxDepth };
}

/** The arc under a canvas-local point, null over gaps/outside, or "hub" over
 *  the center circle. Angles measured like layoutSunburst (0 = up, cw). */
export function arcAtPoint(
  arcs: SunburstArc[],
  geom: SunburstGeom,
  x: number,
  y: number,
): SunburstArc | "hub" | null {
  const dx = x - geom.cx;
  const dy = y - geom.cy;
  const r = Math.sqrt(dx * dx + dy * dy);
  if (r <= geom.r0) return "hub";
  const ring = Math.floor((r - geom.r0) / geom.ringW) + 1;
  if (ring > geom.maxDepth) return null;
  let angle = Math.atan2(dx, -dy); // 0 at 12 o'clock, clockwise
  if (angle < 0) angle += Math.PI * 2;
  for (const a of arcs) {
    if (a.ring === ring && angle >= a.a0 && angle < a.a1) return a;
  }
  return null;
}
