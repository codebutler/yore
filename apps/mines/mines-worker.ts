// Mines' picture, drawn in its painter worker from the frame game.ts posts.

import type { Paint, Painter } from "../../sdk/gui/drawing.ts";
import {
  drawToyFrames,
  fillRgb,
  strokeRgb,
  toyRect,
  toyText,
  toyTextWidth,
} from "../../sdk/lib/toy-shell/draw.ts";
import { MINES_CELL, type MinesFrame } from "./mines-frame.ts";

type Rgb = readonly [number, number, number];
const NUMBER_COLORS_LIGHT: readonly Rgb[] = [
  [0, 0, 0],
  [31, 95, 191],
  [47, 138, 58],
  [201, 48, 48],
  [91, 42, 140],
  [138, 58, 31],
  [42, 140, 140],
  [20, 30, 50],
  [80, 80, 90],
];
const NUMBER_COLORS_DARK: readonly Rgb[] = [
  [0, 0, 0],
  [122, 180, 255],
  [111, 208, 120],
  [255, 133, 133],
  [195, 155, 255],
  [255, 174, 124],
  [123, 228, 228],
  [225, 235, 250],
  [170, 180, 200],
];

/** A 24-unit pixel sprite, `size` pixels across, centred on cx, cy. */
function sprite(
  p: Painter,
  cx: number,
  cy: number,
  size: number,
  paint: Paint,
  rects: readonly (readonly [number, number, number, number])[],
): void {
  const s = size / 24;
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;
  for (const [x, y, w, h] of rects) p.drawRect(x0 + x * s, y0 + y * s, w * s, h * s, paint);
}

const BOMB = [
  [8, 8, 8, 2],
  [8, 18, 8, 2],
  [6, 10, 2, 8],
  [16, 10, 2, 8],
  [8, 10, 8, 8],
  [13, 6, 2, 2],
  [14, 4, 2, 2],
  [16, 2, 2, 2],
  [18, 0, 2, 2],
] as const;
const FLAG = [
  [4, 2, 2, 20],
  [4, 4, 16, 2],
  [16, 6, 2, 2],
  [14, 8, 2, 2],
  [16, 10, 2, 2],
  [4, 12, 16, 2],
] as const;

drawToyFrames<MinesFrame>((p, f) => {
  const { width: W, height: H, cell: GCELL, dark } = f;
  const numberColors = dark ? NUMBER_COLORS_DARK : NUMBER_COLORS_LIGHT;
  const unrevealedFill = dark ? fillRgb(120, 180, 255, 0.1) : fillRgb(50, 95, 175, 0.07);
  const unrevealedStroke = dark ? strokeRgb(120, 180, 255, 0.22) : strokeRgb(50, 95, 175, 0.18);
  const revealedFill = dark ? fillRgb(120, 180, 255, 0.03) : fillRgb(50, 95, 175, 0.025);
  const flag = dark ? fillRgb(255, 133, 133, 0.95) : fillRgb(201, 48, 48, 0.9);
  const mineHit = fillRgb(201, 48, 48, 0.85);
  const text = dark ? fillRgb(200, 225, 255, 0.95) : fillRgb(40, 60, 120, 0.9);

  for (let r = 0; r < f.rows; r++) {
    for (let c = 0; c < f.cols; c++) {
      const code = f.cells[r * f.cols + c]!;
      if (code === MINES_CELL.WALL) continue;
      const x = c * GCELL;
      const y = r * GCELL;
      if (code === MINES_CELL.MINE || code === MINES_CELL.MINE_HIT) {
        p.drawRect(x, y, GCELL, GCELL, code === MINES_CELL.MINE_HIT ? mineHit : unrevealedFill);
        sprite(p, x + GCELL / 2, y + GCELL / 2, 22, text, BOMB);
      } else if (code === MINES_CELL.HIDDEN || code === MINES_CELL.FLAGGED) {
        p.drawRect(x, y, GCELL, GCELL, unrevealedFill);
        toyRect(p, x, y, GCELL - 1, GCELL - 1, null, unrevealedStroke);
        if (code === MINES_CELL.FLAGGED) sprite(p, x + GCELL / 2, y + GCELL / 2, 22, flag, FLAG);
      } else {
        p.drawRect(x, y, GCELL, GCELL, revealedFill);
        if (code > 0) {
          const [cr, cg, cb] = numberColors[code]!;
          toyText(p, String(code), x + GCELL / 2, y + GCELL / 2, fillRgb(cr, cg, cb), {
            size: 22,
            bold: true,
            align: "center",
            baseline: "middle",
          });
        }
      }
    }
  }

  // The HUD on the desktop only: a window shows it in its statusbar.
  if (!f.windowed) {
    const hud = `MINES · ${String(f.remaining).padStart(3, "0")}  TIME ${String(f.seconds).padStart(3, "0")}  R restart · ESC quit`;
    const padX = 12;
    const w = toyTextWidth(p, hud, { size: 20 }) + padX * 2;
    toyRect(
      p,
      20,
      20,
      w,
      36,
      dark ? fillRgb(20, 30, 50, 0.85) : fillRgb(242, 246, 250, 0.9),
      dark ? strokeRgb(140, 195, 255, 0.6) : strokeRgb(40, 70, 140, 0.55),
    );
    toyText(p, hud, 20 + padX, 38, text, { size: 20, baseline: "middle" });
  }

  if (f.phase === "won" || f.phase === "lost") {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.55) : fillRgb(255, 255, 255, 0.55));
    toyText(p, f.phase === "won" ? "CLEARED!" : "BOOM", W / 2, H / 2 - 30, text, {
      size: 64,
      align: "center",
    });
    toyText(p, `Time: ${f.seconds}s`, W / 2, H / 2 + 16, text, { size: 24, align: "center" });
    toyText(p, "Click anywhere · R · ESC", W / 2, H / 2 + 56, text, {
      size: 20,
      align: "center",
    });
  }
});
