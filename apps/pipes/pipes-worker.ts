// Pipes' picture, drawn in its painter worker on the desktop layer: the
// Windows 95 OG. Pipes extrude across the screen on the 10 px blueprint
// grid, turning 90° now and then, dead-ending when they hit themselves or
// each other; when the field fills past a threshold it clears and a new run
// starts. Update steps the pipes 14 times a second; Paint strokes one path
// per colour, so a frame costs the same however full the field is.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, Path, Shadow } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";

const CELL = 10;
const STEP_HZ = 14;
const MAX_PIPES = 5;
const TURN_PROB = 0.22;
const FILL_CLEAR_RATIO = 0.42;
const PIPE_WIDTH_RATIO = 0.62; // of CELL
const COLORS = ["#78c8ff", "#b48cff", "#ffb478", "#78ffc8", "#ffdc78", "#ff8cc8"].map((hex) =>
  Color.hex(hex),
);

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
  color: Color;
  alive: boolean;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: Color;
}

interface PipesState {
  occupied: Set<number>;
  segments: Segment[];
  pipes: Pipe[];
  cols: number;
  rows: number;
}

function key(x: number, y: number) {
  return x * 100000 + y;
}

function directionAt(index: number): PipeDir {
  const direction = DIRS[index];
  if (direction === undefined)
    throw new RangeError(`Invalid pipe direction index: ${String(index)}`);
  return direction;
}

function pickColor(): Color {
  const color = COLORS[Math.floor(Math.random() * COLORS.length)];
  if (color === undefined) throw new RangeError("Pipe color palette is empty");
  return color;
}

function freshState(): PipesState {
  return {
    occupied: new Set(),
    segments: [],
    pipes: [],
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
    const dir = directionAt(Math.floor(Math.random() * 4));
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
            ? directionAt(2)
            : directionAt(3)
          : Math.random() < 0.5
            ? directionAt(0)
            : directionAt(1);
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

// This worker is one run of the saver: its module scope is the instance.
const s = freshState();
let sinceStep = 0;

workerCanvas()
  .onUpdate(({ elapsed }) => {
    if (!s.cols) return;
    sinceStep += elapsed;
    if (sinceStep > 1 / STEP_HZ) {
      step(s);
      sinceStep = 0;
    }
  })
  .onPaint(({ painter: p }) => {
    const cols = Math.floor(p.width / CELL);
    const rows = Math.floor(p.height / CELL);
    if (cols !== s.cols || rows !== s.rows) {
      // The screen changed size: start cleanly rather than keep stale cells.
      s.occupied.clear();
      s.segments.length = 0;
      s.pipes.length = 0;
      s.cols = cols;
      s.rows = rows;
    }
    p.clear();
    // One path per colour, stroked once.
    const byColor = new Map<Color, Path>();
    for (const seg of s.segments) {
      let path = byColor.get(seg.color);
      if (!path) byColor.set(seg.color, (path = new Path()));
      path
        .moveTo(seg.x1 * CELL + CELL / 2, seg.y1 * CELL + CELL / 2)
        .lineTo(seg.x2 * CELL + CELL / 2, seg.y2 * CELL + CELL / 2);
    }
    for (const [color, path] of byColor)
      p.drawPath(
        path,
        new Paint()
          .stroke(CELL * PIPE_WIDTH_RATIO)
          .cap("butt")
          .color(color)
          .imageFilter(new Shadow(0, 0, 3, color)),
      );
  });
