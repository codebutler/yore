// Tetris' picture, drawn in its painter worker from the frame game.ts posts.

import { Paint, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { drawToyFrames, fillRgb, toyRect, toyText } from "../../sdk/lib/toy-shell/draw.ts";
import { PIECE_COLORS, type TetrisFrame } from "./tetris-frame.ts";

// The design the picture is laid out in, scaled to fit the canvas.
const PLAYFIELD_W = 220; // 22px cells × 10
const PLAYFIELD_H = 440; // 22px cells × 20
const PANEL_W = 140;
const PANEL_GAP = 10;
const DESIGN_W = PLAYFIELD_W + PANEL_GAP + PANEL_W; // 370
const DESIGN_H = PLAYFIELD_H; // 440
const CELL = 22;

const rgbOf = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

/** A fill in a #rrggbb colour, at opacity. */
const fill = (hex: string, opacity = 1) => new Paint().color(Color.hex(hex)).alpha(opacity);

/** A block, with an inset highlight and shadow for a chunky 3d feel. */
function drawBlock(p: Painter, color: string, px: number, py: number, size: number, alpha = 1) {
  const [r, g, b] = rgbOf(color);
  const edge = Math.max(1, size * 0.18);
  p.drawRect(px, py, size, size, fillRgb(r, g, b, alpha));
  p.drawRect(px, py, size, edge, fillRgb(255, 255, 255, 0.28 * alpha));
  p.drawRect(px, py, edge, size, fillRgb(255, 255, 255, 0.28 * alpha));
  p.drawRect(px, py + size - edge, size, edge, fillRgb(0, 0, 0, 0.28 * alpha));
  p.drawRect(px + size - edge, py, edge, size, fillRgb(0, 0, 0, 0.28 * alpha));
}

function drawGhostBlock(p: Painter, color: string, px: number, py: number, size: number) {
  const [r, g, b] = rgbOf(color);
  p.drawRect(px, py, size, size, fillRgb(r, g, b, 0.22));
  p.drawRect(
    px + 1,
    py + 1,
    size - 2,
    size - 2,
    new Paint().stroke(1.5).color(Color.hex(color)).alpha(0.9),
  );
}

/** A piece's unrotated cells, centred in a box. */
function drawPiecePreview(
  p: Painter,
  id: number,
  cells: readonly number[],
  originX: number,
  originY: number,
  boxW: number,
  boxH: number,
  alpha = 1,
) {
  let minX = 4,
    maxX = -1,
    minY = 4,
    maxY = -1;
  for (let i = 0; i < cells.length; i += 2) {
    const cx = cells[i]!,
      cy = cells[i + 1]!;
    if (cx < minX) minX = cx;
    if (cx > maxX) maxX = cx;
    if (cy < minY) minY = cy;
    if (cy > maxY) maxY = cy;
  }
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const cell = Math.min(boxW / 4.5, boxH / 4.5);
  const px = originX + (boxW - w * cell) / 2 - minX * cell;
  const py = originY + (boxH - h * cell) / 2 - minY * cell;
  const color = PIECE_COLORS[id]!;
  for (let i = 0; i < cells.length; i += 2) {
    drawBlock(p, color, px + cells[i]! * cell, py + cells[i + 1]! * cell, cell, alpha);
  }
}

drawToyFrames<TetrisFrame>((p, f) => {
  const { width: W, height: H, dark } = f;
  const scale = Math.min(W / DESIGN_W, H / DESIGN_H);
  const offX = (W - DESIGN_W * scale) / 2;
  const offY = (H - DESIGN_H * scale) / 2;
  const fieldW = PLAYFIELD_W * scale;
  const fieldH = PLAYFIELD_H * scale;
  const cellPx = CELL * scale;

  // Palette mirrors tokens.css (--c-fg / --c-accent / --bg-window) so
  // Tetris reads as part of the same theme as the rest of the desktop.
  p.drawRect(0, 0, W, H, fill(dark ? "#0b1220" : "#f2f6fa"));
  p.drawRect(offX, offY, fieldW, fieldH, fill(dark ? "#020617" : "#e1e8f1"));

  const grid = new Paint()
    .stroke(1)
    .color(Color.hex(dark ? "#94a3b8" : "#283c78"))
    .alpha(0.1);
  for (let x = 1; x < f.cols; x++) {
    p.drawLine(offX + x * cellPx, offY, offX + x * cellPx, offY + fieldH, grid);
  }
  for (let y = 1; y < f.rows; y++) {
    p.drawLine(offX, offY + y * cellPx, offX + fieldW, offY + y * cellPx, grid);
  }

  // Locked blocks.
  for (let y = 0; y < f.rows; y++) {
    for (let x = 0; x < f.cols; x++) {
      const id = f.well[y * f.cols + x];
      if (id) drawBlock(p, PIECE_COLORS[id]!, offX + x * cellPx, offY + y * cellPx, cellPx);
    }
  }

  // Ghost piece + current piece.
  if (f.piece) {
    const color = PIECE_COLORS[f.piece]!;
    const cells = f.pieceCells;
    for (let i = 0; i < cells.length; i += 2) {
      const bx = cells[i]!;
      const by = cells[i + 1]! + f.ghostDrop;
      if (by >= 0) drawGhostBlock(p, color, offX + bx * cellPx, offY + by * cellPx, cellPx);
    }
    for (let i = 0; i < cells.length; i += 2) {
      const bx = cells[i]!;
      const by = cells[i + 1]!;
      if (by >= 0) drawBlock(p, color, offX + bx * cellPx, offY + by * cellPx, cellPx);
    }
  }

  const rule = new Paint()
    .stroke(1.5)
    .color(Color.hex(dark ? "#94a3b8" : "#283c78"))
    .alpha(0.35);
  toyRect(p, offX - 0.75, offY - 0.75, fieldW, fieldH, null, rule, 1.5);

  // ── Side panel ──
  const panelX = PLAYFIELD_W + PANEL_GAP;
  const previewBoxH = 80;
  const labelGap = 18;
  const panelRule = new Paint()
    .stroke(1)
    .color(Color.hex(dark ? "#94a3b8" : "#283c78"))
    .alpha(0.35);

  function drawPanelSection(yTop: number, label: string, drawInside: (innerY: number) => void) {
    p.drawRect(
      offX + panelX * scale,
      offY + yTop * scale,
      PANEL_W * scale,
      (previewBoxH + labelGap) * scale,
      fill(dark ? "#0f172a" : "#ffffff", 0.85),
    );
    toyRect(
      p,
      offX + panelX * scale + (scale - 1) / 2,
      offY + yTop * scale + (scale - 1) / 2,
      (PANEL_W - 1) * scale,
      (previewBoxH + labelGap - 1) * scale,
      null,
      panelRule,
    );
    toyText(
      p,
      label,
      offX + (panelX + 8) * scale,
      offY + (yTop + 4) * scale,
      fill(dark ? "#e2e8f0" : "#1e3a5f", 0.65),
      { size: 12 * scale, baseline: "top" },
    );
    drawInside(yTop + labelGap);
  }

  drawPanelSection(0, "NEXT", (innerY) => {
    if (f.next)
      drawPiecePreview(
        p,
        f.next,
        f.nextCells,
        offX + panelX * scale,
        offY + innerY * scale,
        PANEL_W * scale,
        previewBoxH * scale,
      );
  });

  drawPanelSection(previewBoxH + labelGap + 8, "HOLD", (innerY) => {
    if (f.hold)
      drawPiecePreview(
        p,
        f.hold,
        f.holdCells,
        offX + panelX * scale,
        offY + innerY * scale,
        PANEL_W * scale,
        previewBoxH * scale,
        f.holdLocked ? 0.4 : 1,
      );
  });

  // SCORE / LINES / LEVEL used to live here as a third panel section.
  // They now ride in the surrounding yore-statusbar so the side panel
  // only carries piece previews — which are play-area data, not chrome.

  if (f.phase === "paused" || f.phase === "gameover") {
    const cx = offX + fieldW / 2;
    const cy = offY + fieldH / 2;
    const ink = fill(dark ? "#e2e8f0" : "#1e3a5f");
    const centred = (size: number) =>
      ({ size: size * scale, align: "center", baseline: "middle" }) as const;
    p.drawRect(offX, offY, fieldW, fieldH, fill(dark ? "#020617" : "#ffffff", 0.65));
    if (f.phase === "paused") {
      toyText(p, "PAUSED", cx, cy - 10 * scale, ink, centred(40));
      toyText(p, "Press P to resume", cx, cy + 18 * scale, ink, centred(16));
    } else {
      toyText(p, "GAME OVER", cx, cy - 14 * scale, ink, centred(40));
      toyText(p, "Score: " + f.score, cx, cy + 14 * scale, ink, centred(18));
      toyText(p, "Press R to restart", cx, cy + 38 * scale, ink, centred(14));
    }
  }
});
