// Saver-only visual. The Windows 95 OG: pipes randomly extrude across
// the screen on a cell grid, turning 90° occasionally, dead-ending when
// they hit themselves or each other. When the field fills past a
// threshold the grid clears and a new run starts.
//
// All geometry uses the canvas-grid 10 px CELL so the pipes snap to the
// blueprint grid — fits the rest of the desktop's pixel-art idiom.
// Strokes are batched per-color so the per-frame redraw is ~6 stroke
// calls regardless of segment count.
//
// #627: DOM-free — draw()'s ctx arrives as unknown and is narrowed to the
// webworker-lib OffscreenCanvasRenderingContext2D once (canvas-grid.ts's
// shared canvas is a real DOM context at runtime; the two share the full 2D
// drawing surface).

import { registerLayer } from "../../canvas-grid.ts";

const STEP_HZ = 14;
const MAX_PIPES = 5;
const TURN_PROB = 0.22;
const FILL_CLEAR_RATIO = 0.42;
const PIPE_WIDTH_RATIO = 0.62; // of CELL
const COLORS = [
  [120, 200, 255],
  [180, 140, 255],
  [255, 180, 120],
  [120, 255, 200],
  [255, 220, 120],
  [255, 140, 200],
];

const DIRS = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
];

interface PipeDir {
  dx: number;
  dy: number;
}

interface Pipe {
  x: number;
  y: number;
  dir: PipeDir;
  color: number[];
  alive: boolean;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: number[];
}

interface PipesState {
  occupied: Set<number>;
  segments: Segment[];
  pipes: Pipe[];
  lastStep: number;
  cols: number;
  rows: number;
}

function key(x: number, y: number) {
  return x * 100000 + y;
}

function pickColor() {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function freshState(): PipesState {
  return {
    occupied: new Set(),
    segments: [],
    pipes: [],
    lastStep: 0,
    cols: 0,
    rows: 0,
  };
}

function spawnPipe(s: PipesState) {
  // Pick an unoccupied cell and a random outward direction.
  for (let attempt = 0; attempt < 16; attempt++) {
    const x = Math.floor(Math.random() * s.cols);
    const y = Math.floor(Math.random() * s.rows);
    if (s.occupied.has(key(x, y))) continue;
    const dir = DIRS[Math.floor(Math.random() * 4)];
    s.occupied.add(key(x, y));
    s.pipes.push({ x, y, dir, color: pickColor(), alive: true });
    return;
  }
}

function step(s: PipesState) {
  const aliveCount = s.pipes.reduce((n: number, p: Pipe) => n + (p.alive ? 1 : 0), 0);
  for (let i = aliveCount; i < MAX_PIPES; i++) spawnPipe(s);

  for (const p of s.pipes) {
    if (!p.alive) continue;

    let dir = p.dir;
    if (Math.random() < TURN_PROB) {
      // 90° turn: if currently horizontal, switch to vertical; else flip.
      dir =
        dir.dx !== 0
          ? Math.random() < 0.5
            ? DIRS[2]
            : DIRS[3]
          : Math.random() < 0.5
            ? DIRS[0]
            : DIRS[1];
    }

    // Try the chosen direction; if blocked, try the other three.
    const order = [dir, ...DIRS.filter((d) => d !== dir).sort(() => Math.random() - 0.5)];
    let chosen: PipeDir | null = null;
    let nx = 0,
      ny = 0;
    for (const d of order) {
      const tx = p.x + d.dx;
      const ty = p.y + d.dy;
      if (tx < 0 || tx >= s.cols || ty < 0 || ty >= s.rows) continue;
      if (s.occupied.has(key(tx, ty))) continue;
      chosen = d;
      nx = tx;
      ny = ty;
      break;
    }
    if (!chosen) {
      p.alive = false;
      continue;
    }

    s.segments.push({ x1: p.x, y1: p.y, x2: nx, y2: ny, color: p.color });
    s.occupied.add(key(nx, ny));
    p.x = nx;
    p.y = ny;
    p.dir = chosen;
  }

  if (s.occupied.size / (s.cols * s.rows) > FILL_CLEAR_RATIO) {
    s.occupied.clear();
    s.segments.length = 0;
    s.pipes.length = 0;
  }
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let state: PipesState | null = null;

  function start() {
    if (active) return;
    active = true;
    state = freshState();
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    state = null;
  }

  function isActive() {
    return active;
  }

  function draw({
    ctx: ctxUnknown,
    W,
    H,
    CELL,
  }: {
    ctx: unknown; // CanvasRenderingContext2D (DOM-free: not imported)
    W: number;
    H: number;
    CELL: number;
  }) {
    const ctx = ctxUnknown as OffscreenCanvasRenderingContext2D;
    if (!state) return;
    const s = state;
    const cols = Math.floor(W / CELL);
    const rows = Math.floor(H / CELL);
    if (cols !== s.cols || rows !== s.rows) {
      // Viewport changed — restart cleanly rather than risking stale cells.
      s.occupied.clear();
      s.segments.length = 0;
      s.pipes.length = 0;
      s.cols = cols;
      s.rows = rows;
    }

    const now = performance.now();
    if (now - s.lastStep > 1000 / STEP_HZ) {
      step(s);
      s.lastStep = now;
    }

    // Render. Batch by color so we only call stroke() once per color
    // regardless of segment count — keeps perf flat as the field fills.
    const byColor = new Map();
    for (const seg of s.segments) {
      const k = seg.color[0] * 65536 + seg.color[1] * 256 + seg.color[2];
      let bucket = byColor.get(k);
      if (!bucket) {
        bucket = { color: seg.color, segs: [] };
        byColor.set(k, bucket);
      }
      bucket.segs.push(seg);
    }

    ctx.lineWidth = CELL * PIPE_WIDTH_RATIO;
    ctx.lineCap = "butt";
    for (const { color, segs } of byColor.values()) {
      ctx.strokeStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
      ctx.shadowColor = ctx.strokeStyle;
      ctx.shadowBlur = 6;
      ctx.beginPath();
      for (const seg of segs) {
        const cx1 = seg.x1 * CELL + CELL / 2;
        const cy1 = seg.y1 * CELL + CELL / 2;
        const cx2 = seg.x2 * CELL + CELL / 2;
        const cy2 = seg.y2 * CELL + CELL / 2;
        ctx.moveTo(cx1, cy1);
        ctx.lineTo(cx2, cy2);
      }
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
  }

  return { start, stop, isActive };
}
