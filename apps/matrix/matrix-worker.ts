// Matrix's picture, drawn in its painter worker on the desktop layer. Each
// column hosts multiple concurrent strands at varied "depths": close strands
// are larger, faster, and more opaque; far strands are smaller and more
// transparent. Columns sit on the 10 px blueprint grid. Update moves the
// rain; Paint draws it over a clear canvas, so the desktop's grid shows
// through.
//
// The glyphs are drawn here as strokes, not text: none of the faces a
// painter worker can draw text in (VT323, the system monospace face, Bitcount) has
// the halfwidth katakana, and the worker has no font fallback — the old
// page canvas got them from the system's monospace font.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, Path, Shadow } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { itemAt } from "../../sdk/std/array.ts";

const CELL = 10; // the desktop's blueprint grid
const TRAIL_MIN = 8;
const TRAIL_MAX = 22;
const SPEED_MIN = 3; // scale-cells/sec; pixel velocity scales with depth
const SPEED_MAX = 11;
const HEAD_ALPHA = 1.0;
const TRAIL_MAX_ALPHA = 0.55;
const MUTATE_RATE = 0.45; // per trail cell, per second — quiet shimmer
const MUTATE_DEPTH = 4; // only the N cells closest to the head re-roll
const MAX_STRANDS_PER_COL = 3;
const SPAWN_RATE = 0.45; // expected new strands/sec per non-full column
const COLD_RESPAWN_PROB = 0.04;
const SCALE_MIN = 1.0;
const SCALE_MAX = 2.6;
const DEPTH_BIAS = 1.6;
const FAR_ALPHA = 0.32;
const GLOW_BLUR = 10; // px, the old canvas shadowBlur (sigma = blur / 2)
// The nearest strands' glyphs are set at this size (what the text was).
const FONT_SIZE = Math.ceil((CELL + 2) * SCALE_MAX);

// Each glyph is strokes on a 4 × 6 grid (x right, y down): polylines of
// "x,y" points, strokes separated by "|". Drawn centred on its cell, the
// grid is 0.7 of the font size tall — about a halfwidth glyph's ink.
const GLYPH_W = 4;
const GLYPH_H = 6;
const GLYPH_UNIT = (FONT_SIZE * 0.7) / GLYPH_H; // px per grid step, nearest strands
const STROKE = 0.55; // in grid steps, so it thins with depth

// Canonical Matrix code mix: mostly mirrored halfwidth katakana, a few
// digits, the lone Latin letter Z, and a couple of punctuation marks.
const KATAKANA_STROKES: Readonly<Record<string, string>> = {
  ｱ: "0,0.5 4,0.5 3,2|2,1.8 2,4 0.8,6",
  ｲ: "3.5,0 0,3|2,1.8 2,6",
  ｳ: "2,0 2,1.2|0.3,2.5 0.3,1.2 3.7,1.2 3.7,2.5 1.5,6",
  ｴ: "0.5,0.8 3.5,0.8|2,0.8 2,5.5|0,5.5 4,5.5",
  ｵ: "0,1.8 4,1.8|2.8,0 2.8,6 2,5.5|2.8,1.8 0,5",
  ｶ: "0.2,1.8 3.8,1.8 3.6,5.5 2.8,6|1.8,0 1.6,3.5 0.2,6",
  ｷ: "0.5,1.5 3.5,1.5|0,3.5 4,3.5|2,0 2.2,6",
  ｸ: "1.5,0 0,2.5|1.2,1 3.8,1 2.8,4 0.8,6",
  ｹ: "1.5,0 0,3|0.8,1.8 4,1.8|2.6,1.8 2.4,4 1.2,6",
  ｺ: "0.3,0.8 3.7,0.8 3.7,5.5 0.3,5.5",
  ｻ: "0,2 4,2|1.2,0.5 1.2,3.5|2.8,0 2.8,3.5 1.5,6",
  ｼ: "0.5,0.5 1.5,1.2|0.3,2.3 1.3,3|0.5,6 2.5,4.5 4,1.5",
  ｽ: "0.5,0.8 3.5,0.8 0,6|2,3.5 4,6",
  ｾ: "0,2 4,2 3,3.2|1.3,0 1.3,5.5 3.8,5.5",
  ｿ: "0.5,0.8 1.3,2.5|3.8,0.5 3.2,3 1,6",
  ﾀ: "1.5,0 0,2.5|1.2,1 3.8,1 2.8,4 0.8,6|1.3,2.7 3,4",
  ﾁ: "3.5,0 0.8,0.8|0,2.5 4,2.5|2.2,0.6 2.2,4 1.2,6",
  ﾂ: "0.3,0.8 0.9,2.3|1.6,0.5 2.2,2|4,0.8 3.3,3.5 1,6",
  ﾃ: "0.8,0.5 3.2,0.5|0,2 4,2|2,2 2,4 1,6",
  ﾄ: "1.2,0 1.2,6|1.2,2.5 3.5,3.8",
  ﾅ: "0,2 4,2|2.4,0 2.4,4 1,6",
  ﾆ: "0.7,1.2 3.3,1.2|0,5 4,5",
  ﾇ: "0.5,0.8 3.5,0.8 0.3,6|1,3 3.5,5",
  ﾈ: "2,0 2,1|0.5,1.5 3.5,1.5 0,4.5|2,3 2,6|2.6,3.5 4,4.8",
  ﾉ: "3.5,0 3,3 0.5,6",
  ﾊ: "1.5,1.2 0,5.5|2.5,1.2 4,5.5",
  ﾋ: "3.5,2 0.8,2.8|0.8,0 0.8,5.5 3.8,5.5",
  ﾌ: "0.3,0.8 3.7,0.8 3,3.5 1,6",
  ﾍ: "0,4 1.3,2.2 4,5",
  ﾎ: "0,1.8 4,1.8|2,0 2,6|1,3.2 0,5|3,3.2 4,5",
  ﾏ: "0,1 4,1 2,4|1.2,3 2.8,5.5",
  ﾐ: "0.8,0.5 3.2,1.3|0.8,2.5 3.2,3.3|0.5,4.5 3.5,5.7",
  ﾑ: "2,0 0.3,5 3.5,4.5|2.8,3.5 3.8,5.5",
  ﾒ: "3.5,0 0.3,6|0.8,2 3.5,5",
  ﾓ: "0.5,0.8 3.5,0.8|0,2.8 4,2.8|1.8,0.8 1.8,5.5 4,5.5",
  ﾔ: "0,2 4,1.5 3,3|1.2,0 2.5,6",
  ﾕ: "0.5,1 3.2,1 3.2,5|0,5 4,5",
  ﾖ: "0.3,0.6 3.7,0.6 3.7,5.5 0.3,5.5|0.8,3 3.7,3",
  ﾗ: "0.8,0.4 3.2,0.4|0.3,2 3.7,2 3,4 1,6",
  ﾘ: "0.8,0.5 0.8,3.5|3.2,0 3.2,3.5 1.5,6",
  ﾙ: "1.2,0.5 1.2,3.5 0,6|2.6,0 2.6,5.5 4,4",
  ﾚ: "0.8,0 0.8,6 4,3.5",
  ﾛ: "0.3,0.8 3.7,0.8 3.7,5.5 0.3,5.5 0.3,0.8",
  ﾜ: "0.3,2.5 0.3,0.8 3.7,0.8 3.2,3.5 1.2,6",
  ﾝ: "0.5,1 1.5,2|0.5,6 2.5,4.5 4,1.8",
};
const OTHER_STROKES: Readonly<Record<string, string>> = {
  "0": "1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0",
  "1": "1,1 2.2,0 2.2,6|1,6 3.4,6",
  "2": "0,1 1,0 3,0 4,1 4,2 0,6 4,6",
  "3": "0,0 4,0 2,2.5 3,2.5 4,3.5 4,5 3,6 1,6 0,5",
  "4": "3,6 3,0 0,4 4,4",
  "5": "4,0 0,0 0,2.5 3,2.5 4,3.5 4,5 3,6 0,6",
  "6": "3.5,0 1,0 0,1 0,5 1,6 3,6 4,5 4,3.5 3,2.5 0,2.5",
  "7": "0,0 4,0 1.5,6",
  "8": "1,0 3,0 4,1 4,2 3,3 1,3 0,4 0,5 1,6 3,6 4,5 4,4 3,3 1,3 0,2 0,1 1,0",
  "9": "4,3.5 1,3.5 0,2.5 0,1 1,0 3,0 4,1 4,5 3,6 0.5,6",
  Z: "0,0 4,0 0,6 4,6",
  ":": "2,1.8 2,2.2|2,4.3 2,4.7",
  "=": "0.3,2.2 3.7,2.2|0.3,4 3.7,4",
  ".": "2,5.6 2,6",
  "-": "0.5,3 3.5,3",
};

interface Glyph {
  readonly path: Path;
  // Katakana are drawn mirrored, as on the films' screens.
  readonly mirrored: boolean;
}

/** A glyph's strokes as one path, centred on 0,0 in grid steps. */
function glyphPath(strokes: string): Path {
  const path = new Path();
  for (const stroke of strokes.split("|")) {
    stroke.split(" ").forEach((point, i) => {
      const [x, y] = point.split(",").map(Number);
      if (x === undefined || y === undefined) return;
      const px = x - GLYPH_W / 2;
      const py = y - GLYPH_H / 2;
      if (i === 0) path.moveTo(px, py);
      else path.lineTo(px, py);
    });
  }
  return path;
}

const GLYPHS: readonly Glyph[] = [
  ...Object.values(KATAKANA_STROKES).map((s) => ({ path: glyphPath(s), mirrored: true })),
  ...Object.values(OTHER_STROKES).map((s) => ({ path: glyphPath(s), mirrored: false })),
];
const KATAKANA_COUNT = Object.keys(KATAKANA_STROKES).length;
// The weighted pick pool repeats katakana so they show up ~3× as often as
// anything else.
const PICK_POOL: readonly number[] = [
  ...[0, 1, 2].flatMap(() => Array.from({ length: KATAKANA_COUNT }, (_, i) => i)),
  ...Array.from({ length: GLYPHS.length - KATAKANA_COUNT }, (_, i) => KATAKANA_COUNT + i),
];

function pick(): number {
  const index = PICK_POOL[(Math.random() * PICK_POOL.length) | 0];
  if (index === undefined) throw new Error("Matrix glyph pool is empty");
  return index;
}

// One paint per alpha step: glyphs fade through ALPHA_STEPS shades of the
// accent, so a frame reuses a few dozen paints instead of making thousands.
const ALPHA_STEPS = 64;
const GLYPH_PAINTS: readonly Paint[] = Array.from({ length: ALPHA_STEPS + 1 }, (_, i) =>
  new Paint()
    .color(Color.accent)
    .alpha(i / ALPHA_STEPS)
    .stroke(STROKE)
    .cap("round")
    .join("round"),
);
// The glow: one shadow under the whole layer of glyphs, so each glyph's own
// alpha shapes its glow, as the old per-glyph shadow did.
const GLOW = new Paint().imageFilter(new Shadow(0, 0, GLOW_BLUR / 2, Color.accent));

interface Strand {
  pos: number;
  speed: number;
  trail: number;
  lastHead: number;
  chars: number[]; // glyph index per row (sparse)
  scale: number;
  depth: number;
  alphaMul: number;
}

interface Column {
  strands: Strand[];
}

function newStrand(): Strand {
  const depth = Math.pow(Math.random(), DEPTH_BIAS);
  const scale = SCALE_MIN + (SCALE_MAX - SCALE_MIN) * depth;
  return {
    pos: -Math.random() * 40,
    speed: SPEED_MIN + Math.random() * (SPEED_MAX - SPEED_MIN),
    trail: (TRAIL_MIN + Math.random() * (TRAIL_MAX - TRAIL_MIN)) | 0,
    lastHead: -Infinity,
    chars: [],
    scale,
    depth,
    alphaMul: FAR_ALPHA + (1 - FAR_ALPHA) * depth,
  };
}

// This worker is one run of the wallpaper: its module scope is the instance.
let columns: Column[] = [];
let paused = false;
// The screen's size, from the last Paint (Update has no painter).
let width = 0;
let height = 0;

workerCanvas()
  .onMessage((data) => {
    if (typeof data === "object" && data !== null && "kind" in data && data.kind === "pause")
      paused = !paused;
  })
  .onUpdate(({ elapsed }) => {
    if (!width) return;
    // Zero dt while paused freezes positions, mutations, and new spawns;
    // Paint still draws the frozen rain.
    const dt = paused ? 0 : elapsed;
    const cols = Math.ceil(width / CELL) + 1;
    while (columns.length < cols) columns.push({ strands: [newStrand()] });
    if (columns.length > cols) columns.length = cols;

    for (const col of columns) {
      if (col.strands.length < MAX_STRANDS_PER_COL && Math.random() < SPAWN_RATE * dt) {
        col.strands.push(newStrand());
      }
      if (col.strands.length === 0 && Math.random() < COLD_RESPAWN_PROB) {
        col.strands.push(newStrand());
      }
      col.strands.sort((a, b) => a.depth - b.depth);

      for (let si = col.strands.length - 1; si >= 0; si--) {
        const s = col.strands[si];
        if (s === undefined) continue;
        s.pos += s.speed * dt;
        const cellPx = s.scale * CELL;
        const headRow = Math.floor(s.pos);
        if (headRow !== s.lastHead && headRow >= 0) {
          s.chars[headRow] = pick();
          s.lastHead = headRow;
        }
        // Mutations only happen near the leading edge, on screen — once a
        // char drifts deeper into the trail it locks in for the rest of its
        // life.
        for (let t = 1; t <= MUTATE_DEPTH && t < s.trail; t++) {
          const r = headRow - t;
          if (r < 0) continue;
          const rowYTop = r * cellPx;
          if (rowYTop > height || rowYTop < -cellPx) continue;
          if (itemAt(s.chars, r) !== undefined && Math.random() < MUTATE_RATE * dt)
            s.chars[r] = pick();
        }
        if ((s.pos - s.trail) * cellPx > height) col.strands.splice(si, 1);
      }
    }
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    p.clear();
    p.saveLayer(GLOW);
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i];
      if (col === undefined) continue;
      const xCenter = i * CELL + CELL / 2;
      for (let si = col.strands.length - 1; si >= 0; si--) {
        const s = col.strands[si];
        if (s === undefined) continue;
        const cellPx = s.scale * CELL;
        const headRow = Math.floor(s.pos);
        const unit = (s.scale / SCALE_MAX) * GLYPH_UNIT;
        for (let t = 0; t < s.trail; t++) {
          const r = headRow - t;
          if (r < 0) continue;
          // Anchor every cell to its integer row — the head jumps cell-to-cell
          // at `speed` jumps/sec. Using `s.pos` here made trail chars drift
          // sub-pixel and snap upward at each row crossing, which read as the
          // glyphs cycling upward instead of the rain falling.
          const rowYTop = r * cellPx;
          if (rowYTop > height || rowYTop < -cellPx) continue;
          const index = itemAt(s.chars, r);
          if (index === undefined) continue;
          const glyph = GLYPHS[index];
          if (glyph === undefined) continue;
          const alpha =
            t === 0 ? HEAD_ALPHA * s.alphaMul : TRAIL_MAX_ALPHA * (1 - t / s.trail) * s.alphaMul;
          p.save();
          p.translate(xCenter, rowYTop + cellPx / 2);
          p.scale(glyph.mirrored ? -unit : unit, unit);
          const paint = GLYPH_PAINTS[Math.round(alpha * ALPHA_STEPS)];
          if (paint !== undefined) p.drawPath(glyph.path, paint);
          p.restore();
        }
      }
    }
    p.restore();
  });
