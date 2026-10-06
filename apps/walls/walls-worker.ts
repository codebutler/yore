// Walls' picture, drawn in its painter worker from the frame game.ts posts.

import { Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import {
  drawToyFrames,
  fillRgb,
  strokeRgb,
  toyRect,
  toyText,
  toyTextWidth,
} from "../../sdk/lib/toy-shell/draw.ts";
import type { WallsFrame } from "./walls-frame.ts";

/** Fills each row run (col, row, length triples, in cells). */
function drawRuns(p: Painter, runs: readonly number[], cell: number, fill: Paint): void {
  for (let i = 0; i + 2 < runs.length; i += 3)
    p.drawRect(runs[i]! * cell, runs[i + 1]! * cell, runs[i + 2]! * cell, cell, fill);
}

/** A double-headed arrow, ↕ or ↔, in a glyph cell `advance` wide whose
 *  middle is at y. VT323 has neither arrow (the old canvas text fell back
 *  to the system monospace face for it; a Painter font has no fallback),
 *  so it is drawn. */
function drawArrow(
  p: Painter,
  vertical: boolean,
  x: number,
  y: number,
  advance: number,
  size: number,
  color: Paint,
): void {
  const cx = x + advance / 2;
  const half = vertical ? size * 0.35 : advance * 0.42;
  const head = size * 0.18;
  const line = color.stroke(size * 0.09);
  const tip = color.fill();
  if (vertical) {
    p.drawLine(cx, y - half + head, cx, y + half - head, line);
    p.drawPath(
      new Path()
        .moveTo(cx, y - half)
        .lineTo(cx - head, y - half + head * 1.2)
        .lineTo(cx + head, y - half + head * 1.2)
        .close()
        .moveTo(cx, y + half)
        .lineTo(cx - head, y + half - head * 1.2)
        .lineTo(cx + head, y + half - head * 1.2)
        .close(),
      tip,
    );
  } else {
    p.drawLine(cx - half + head, y, cx + half - head, y, line);
    p.drawPath(
      new Path()
        .moveTo(cx - half, y)
        .lineTo(cx - half + head * 1.2, y - head)
        .lineTo(cx - half + head * 1.2, y + head)
        .close()
        .moveTo(cx + half, y)
        .lineTo(cx + half - head * 1.2, y - head)
        .lineTo(cx + half - head * 1.2, y + head)
        .close(),
      tip,
    );
  }
}

drawToyFrames<WallsFrame>((p, f) => {
  const { width: W, height: H, cell: CELL, dark } = f;
  const accent = dark ? fillRgb(220, 240, 255) : fillRgb(20, 50, 120);
  const accentDim = dark ? fillRgb(220, 240, 255, 0.55) : fillRgb(20, 50, 120, 0.55);
  const capturedFill = dark ? fillRgb(140, 195, 255, 0.18) : fillRgb(40, 70, 140, 0.12);
  const text = dark ? fillRgb(200, 225, 255, 0.95) : fillRgb(40, 60, 120, 0.9);

  drawRuns(p, f.captured, CELL, capturedFill);
  drawRuns(p, f.walls, CELL, accent);

  if (f.wall.length >= 7) {
    const [left, top, right, bottom, vertical, end1Locked, end2Locked] = f.wall as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    p.drawRect(left, top, right - left, bottom - top, accentDim);
    if (!end1Locked) p.drawRect(left, top, CELL, CELL, accent);
    if (!end2Locked)
      p.drawRect(
        vertical ? left : right - CELL,
        vertical ? bottom - CELL : top,
        CELL,
        CELL,
        accent,
      );
  }

  for (let i = 0; i + 1 < f.balls.length; i += 2)
    p.drawCircle(f.balls[i]!, f.balls[i + 1]!, f.ballRadius, accent);

  if (f.cursor) {
    const [mx, my] = f.cursor as [number, number];
    const line = (dark ? strokeRgb(220, 240, 255, 0.55, 2) : strokeRgb(20, 50, 120, 0.55, 2)).cap(
      "butt",
    );
    if (f.direction === "v") p.drawLine(mx, my - 14, mx, my + 14, line);
    else p.drawLine(mx - 14, my, mx + 14, my, line);
  }

  // HUD panel: wallpaper mode only. A window shows these in its statusbar.
  if (!f.windowed) {
    toyRect(
      p,
      20,
      20,
      460,
      36,
      dark ? fillRgb(20, 30, 50, 0.85) : fillRgb(242, 246, 250, 0.9),
      dark ? strokeRgb(140, 195, 255, 0.6) : strokeRgb(40, 70, 140, 0.55),
    );
    const hud = { size: 20, baseline: "middle" } as const;
    const head = `WALLS · LV ${f.level} · ${f.coveragePct}%/${f.targetPct}% · LIVES ${f.lives} · DIR `;
    toyText(p, head, 32, 38, text, hud);
    // The arrow cell: a monospace fallback glyph's 0.6em advance.
    const arrowX = 32 + toyTextWidth(p, head, hud);
    const advance = hud.size * 0.6;
    drawArrow(p, f.direction === "v", arrowX, 38, advance, hud.size, text);
    toyText(p, " (space)", arrowX + advance, 38, text, hud);
  }

  const overlay = dark ? fillRgb(0, 0, 0, 0.55) : fillRgb(255, 255, 255, 0.55);
  const banner = (title: string, detail: string, hint: string) => {
    p.drawRect(0, 0, W, H, overlay);
    toyText(p, title, W / 2, H / 2 - 30, text, { size: 64, align: "center" });
    toyText(p, detail, W / 2, H / 2 + 16, text, { size: 28, align: "center" });
    toyText(p, hint, W / 2, H / 2 + 56, text, { size: 20, align: "center" });
  };
  if (f.phase === "gameover") {
    banner("GAME OVER", "Score: " + f.score, "Click to restart  ·  ESC to quit");
  } else if (f.phase === "levelclear") {
    banner(
      "LEVEL " + f.level + " CLEARED",
      f.coveragePct + "% captured  ·  Score " + f.score,
      "Click for next level  ·  ESC to quit",
    );
  }
});
