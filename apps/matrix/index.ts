// Matrix rain that lives inside the desktop grid canvas. Each column hosts
// multiple concurrent strands at varied "depths": close strands are larger,
// faster, and more opaque; far strands are smaller and more transparent.
// All sizes are multiples of the 10px blueprint cell so strands stay
// snapped to the grid. Glyphs retain their glow as semantic text values.
// Press Escape to stop.

import { registerLayer, type GridDrawState } from "../../sdk/system/wallpaper.ts";
import { pushHandler } from "../../sdk/system/keyboard.ts";
import { rgbColor } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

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

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let paused = false;
  let columns: ReturnType<typeof newColumn>[] = [];

  function start() {
    if (active) return;
    active = true;
    columns = [];
    paused = false;
    unregisterKey = pushHandler("matrix", (e) => {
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

  function draw({ add, theme, dt: rawDt, H, CELL, oY, cols }: GridDrawState) {
    // Zero dt while paused freezes positions, mutations, and new spawns but
    // keeps painting the current frame so the rain is visibly frozen.
    const dt = paused ? 0 : rawDt;
    const fontSize = Math.ceil((CELL + 2) * SCALE_MAX);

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

        const xCenter = i * CELL + CELL / 2;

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
          const alpha =
            t === 0 ? HEAD_ALPHA * s.alphaMul : TRAIL_MAX_ALPHA * (1 - t / s.trail) * s.alphaMul;
          const destY = rowYTop + cellPx / 2;
          const scale = s.scale / SCALE_MAX;
          add({
            type: "group",
            opacity: alpha,
            transform: {
              translate: [xCenter, destY],
              scale: [isKatakana(ch) ? -scale : scale, scale],
            },
            children: [
              {
                type: "text",
                at: [0, 0],
                text: ch,
                color: colorPaint(
                  rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2]),
                ),
                size: fontSize,
                family: "mono",
                align: "center",
                baseline: "middle",
                shadow: {
                  color: colorPaint(
                    rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2]),
                  ),
                  blur: ATLAS_GLOW_BLUR,
                },
              },
            ],
          });
        }
        if ((s.pos - s.trail) * cellPx > H) {
          col.strands.splice(si, 1);
        }
      }
    }
  }

  return { start, stop, isActive };
}
