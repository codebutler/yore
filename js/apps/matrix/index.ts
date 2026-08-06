// Matrix rain that lives inside the desktop grid canvas. Each column hosts
// multiple concurrent strands at varied "depths": close strands are larger,
// faster, and more opaque; far strands are smaller and more transparent.
// All sizes are multiples of the 10px blueprint cell so strands stay
// snapped to the grid. Glyphs are pre-rendered into an offscreen atlas
// with their glow baked in — the per-frame draw becomes a cheap
// drawImage instead of fillText + shadowBlur. Press Escape to stop.
//
// #627: DOM-free. The atlas is a webworker-lib `OffscreenCanvas` (never
// `document.createElement("canvas")`), and the layer payload's `ctx` is
// narrowed from `unknown` to `OffscreenCanvasRenderingContext2D` once at the
// top of draw() — canvas-grid.ts's shared canvas is a real DOM
// CanvasRenderingContext2D at runtime, but the two context types share the
// entire 2D drawing surface, so the narrowed handle draws identically.

import { registerLayer } from "../../canvas-grid.ts";
import { pushHandler } from "../../keyboard.ts";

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
const ATLAS_GLOW_BLUR = 10; // px, baked into the atlas
const ATLAS_PADDING = 14; // px around each glyph to contain the glow

// Canonical Matrix code mix: mostly mirrored halfwidth katakana, a few
// digits, the lone Latin letter Z, and a couple of punctuation marks.
const KATAKANA = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ";
const OTHERS = "0123456789Z:=.-";
// Atlas holds each unique glyph exactly once; the weighted pick pool
// repeats katakana so they show up ~3× as often as anything else.
const CHARS = [...KATAKANA, ...OTHERS];
const PICK_POOL = [...KATAKANA, ...KATAKANA, ...KATAKANA, ...OTHERS];
const CHAR_INDEX = new Map();
CHARS.forEach((ch, i) => CHAR_INDEX.set(ch, i));

function isKatakana(ch: string) {
  const code = ch.charCodeAt(0);
  return code >= 0xff66 && code <= 0xff9d;
}

function rgb(c: number[]) {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

// The per-frame payload canvas-grid.js passes to every registered layer.
// ctx is typed as unknown to avoid naming a DOM type in this DOM-free module
// — narrowed to the webworker-lib context type once at the top of draw().
type LayerFrame = {
  ctx: unknown; // CanvasRenderingContext2D (DOM-free: not imported)
  theme: { crosshair: number[] };
  now: number;
  dt: number;
  W: number;
  H: number;
  CELL: number;
  oY: number;
  cols: number;
  rows: number;
};

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let paused = false;
  let columns: ReturnType<typeof newColumn>[] = [];
  let atlas: { cellSize: number; canvas: OffscreenCanvas; fontSize: number } | null = null;
  let atlasKey: string | null = null;

  function start() {
    if (active) return;
    active = true;
    columns = [];
    paused = false;
    unregisterKey = pushHandler("matrix", (e: { key: string }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (e.key === " ") {
        paused = !paused;
        return true;
      }
      return false;
    });
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    if (unregisterKey) {
      unregisterKey();
      unregisterKey = null;
    }
    columns = [];
  }

  function isActive() {
    return active;
  }

  function newStrand() {
    const depth = Math.pow(Math.random(), DEPTH_BIAS);
    const scale = SCALE_MIN + (SCALE_MAX - SCALE_MIN) * depth;
    return {
      pos: -Math.random() * 40,
      speed: SPEED_MIN + Math.random() * (SPEED_MAX - SPEED_MIN),
      trail: (TRAIL_MIN + Math.random() * (TRAIL_MAX - TRAIL_MIN)) | 0,
      lastHead: -Infinity,
      chars: [] as string[],
      scale,
      depth,
      alphaMul: FAR_ALPHA + (1 - FAR_ALPHA) * depth,
    };
  }
  function newColumn() {
    return { strands: [newStrand()] };
  }

  // Build a glyph atlas at the maximum scale. Each cell holds one POOL char
  // with its glow already painted; smaller strands sample the same cell and
  // drawImage scales it down. Built lazily on first draw so we have the
  // current theme's accent color available.
  function buildAtlas(CELL: number, color: number[]) {
    const fontSize = Math.ceil((CELL + 2) * SCALE_MAX);
    const cellSize = fontSize + ATLAS_PADDING * 2;
    const canvas = new OffscreenCanvas(cellSize * CHARS.length, cellSize);
    const c = canvas.getContext("2d")!;
    c.font = `${fontSize}px "Share Tech Mono", "VT323", monospace`;
    c.textBaseline = "middle";
    c.textAlign = "center";
    c.fillStyle = rgb(color);

    // Katakana glyphs render mirrored — the canonical "Matrix font" detail.
    // Digits / Z / punctuation stay un-flipped so they remain readable.
    const drawGlyph = (i: number) => {
      const ch = CHARS[i];
      const cx = i * cellSize + cellSize / 2;
      const cy = cellSize / 2;
      if (isKatakana(ch)) {
        c.save();
        c.translate(cx, cy);
        c.scale(-1, 1);
        c.fillText(ch, 0, 0);
        c.restore();
      } else {
        c.fillText(ch, cx, cy);
      }
    };

    // Two-pass bake: soft halo first (shadowBlur), then sharp core on top.
    c.shadowColor = rgb(color);
    c.shadowBlur = ATLAS_GLOW_BLUR;
    for (let i = 0; i < CHARS.length; i++) drawGlyph(i);
    c.shadowBlur = 0;
    for (let i = 0; i < CHARS.length; i++) drawGlyph(i);

    return { canvas, cellSize, fontSize };
  }

  function ensureAtlas(theme: { crosshair: number[] }, CELL: number) {
    // Atlas is keyed by accent color + cell size so a theme change rebuilds it.
    const key = theme.crosshair.join(",") + ":" + CELL;
    if (atlas && atlasKey === key) return;
    atlas = buildAtlas(CELL, theme.crosshair);
    atlasKey = key;
  }

  function draw({ ctx: ctxUnknown, theme, dt: rawDt, H, CELL, oY, cols }: LayerFrame) {
    // The layer payload carries its 2d context as unknown; narrow it once to
    // the webworker-lib context type (the canvas primitive's typing trick —
    // same pattern as js/apps/crosshair/index.ts's draw()).
    const ctx = ctxUnknown as OffscreenCanvasRenderingContext2D;
    // Zero dt while paused freezes positions, mutations, and new spawns but
    // keeps painting the current frame so the rain is visibly frozen.
    const dt = paused ? 0 : rawDt;
    ensureAtlas(theme, CELL);
    if (!atlas) return;
    const aSize = atlas.cellSize;
    const sourceCanvas = atlas.canvas;

    while (columns.length < cols) columns.push(newColumn());
    if (columns.length > cols) columns.length = cols;

    for (let i = 0; i < cols; i++) {
      const col = columns[i];

      if (col.strands.length < MAX_STRANDS_PER_COL && Math.random() < SPAWN_RATE * dt) {
        col.strands.push(newStrand());
      }
      if (col.strands.length === 0 && Math.random() < COLD_RESPAWN_PROB) {
        col.strands.push(newStrand());
      }

      col.strands.sort((a: { depth: number }, b: { depth: number }) => a.depth - b.depth);

      for (let si = col.strands.length - 1; si >= 0; si--) {
        const s = col.strands[si];
        s.pos += s.speed * dt;
        const cellPx = s.scale * CELL;
        const headRow = Math.floor(s.pos);
        if (headRow !== s.lastHead && headRow >= 0) {
          s.chars[headRow] = PICK_POOL[(Math.random() * PICK_POOL.length) | 0];
          s.lastHead = headRow;
        }

        const destSize = aSize * (s.scale / SCALE_MAX);
        const xCenter = i * CELL + CELL / 2;
        const destX = xCenter - destSize / 2;

        for (let t = 0; t < s.trail; t++) {
          const r = headRow - t;
          if (r < 0) continue;
          // Anchor every cell to its integer row — the head jumps cell-to-cell
          // at `speed` jumps/sec. Using `s.pos` here made trail chars drift
          // sub-pixel and snap upward at each row crossing, which read as the
          // glyphs cycling upward instead of the rain falling.
          const rowYTop = r * cellPx + oY;
          if (rowYTop > H || rowYTop < -cellPx) continue;
          // Mutations only happen near the leading edge — once a char drifts
          // deeper into the trail it locks in for the rest of its life.
          if (t > 0 && t <= MUTATE_DEPTH && s.chars[r] && Math.random() < MUTATE_RATE * dt) {
            s.chars[r] = PICK_POOL[(Math.random() * PICK_POOL.length) | 0];
          }
          const ch = s.chars[r];
          if (!ch) continue;
          const idx = CHAR_INDEX.get(ch);
          if (idx === undefined) continue;
          const alpha =
            t === 0 ? HEAD_ALPHA * s.alphaMul : TRAIL_MAX_ALPHA * (1 - t / s.trail) * s.alphaMul;
          // Center the (padded) atlas cell on the row's vertical midpoint so
          // the glyph + its baked glow halo sit visually inside the row.
          const destY = rowYTop + cellPx / 2 - destSize / 2;
          ctx.globalAlpha = alpha;
          ctx.drawImage(
            sourceCanvas,
            idx * aSize,
            0,
            aSize,
            aSize,
            destX,
            destY,
            destSize,
            destSize,
          );
        }
        if ((s.pos - s.trail) * cellPx > H) {
          col.strands.splice(si, 1);
        }
      }
    }
    // Restore alpha so the crosshair / label layers paint at full opacity.
    ctx.globalAlpha = 1;
  }

  return { start, stop, isActive };
}
