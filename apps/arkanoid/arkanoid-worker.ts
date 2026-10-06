// Arkanoid's picture, drawn in its painter worker from the frame game.ts posts.

import {
  drawToyFrames,
  fillRgb,
  rgb,
  strokeRgb,
  toyRect,
  toyText,
} from "../../sdk/lib/toy-shell/draw.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import type { ArkanoidFrame } from "./arkanoid-frame.ts";

const BRICK_COLORS_LIGHT = ["#e53935", "#fb8c00", "#fdd835", "#43a047", "#1e88e5"];
const BRICK_COLORS_DARK = ["#ef5350", "#ffa726", "#ffee58", "#66bb6a", "#42a5f5"];
const brickFills = (palette: readonly string[]) =>
  palette.map((hex) => new Paint().color(Color.hex(hex)));
const BRICK_FILLS_LIGHT = brickFills(BRICK_COLORS_LIGHT);
const BRICK_FILLS_DARK = brickFills(BRICK_COLORS_DARK);

drawToyFrames<ArkanoidFrame>((p, f) => {
  const { width: W, height: H, dark } = f;
  const accent = dark ? new Paint().color(rgb(220, 240, 255)) : new Paint().color(rgb(20, 50, 120));
  const text = dark ? fillRgb(200, 225, 255, 0.95) : fillRgb(40, 60, 120, 0.9);

  const palette = dark ? BRICK_FILLS_DARK : BRICK_FILLS_LIGHT;
  for (let i = 0; i + 4 < f.bricks.length; i += 5) {
    const row = f.bricks[i + 4]!;
    p.drawRect(
      f.bricks[i]!,
      f.bricks[i + 1]!,
      f.bricks[i + 2]!,
      f.bricks[i + 3]!,
      palette[row % palette.length]!,
    );
  }

  p.drawRect(f.paddleX, f.paddleY, f.paddleW, f.paddleH, accent);
  p.drawCircle(f.ballX, f.ballY, f.ballR, accent);

  // Score panel: on the desktop only — a window shows it in its statusbar.
  if (!f.windowed) {
    toyRect(
      p,
      20,
      20,
      240,
      36,
      dark ? fillRgb(20, 30, 50, 0.85) : fillRgb(242, 246, 250, 0.9),
      dark ? strokeRgb(140, 195, 255, 0.6) : strokeRgb(40, 70, 140, 0.55),
    );
    toyText(p, "ARKANOID · SCORE " + f.score, 32, 38, text, { size: 20, baseline: "middle" });
  }

  if (f.phase === "gameover") {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.55) : fillRgb(255, 255, 255, 0.55));
    toyText(p, "GAME OVER", W / 2, H / 2 - 30, text, { size: 64, align: "center" });
    toyText(p, "Score: " + f.score, W / 2, H / 2 + 16, text, { size: 28, align: "center" });
    toyText(p, "Click to restart  ·  ESC to quit", W / 2, H / 2 + 56, text, {
      size: 20,
      align: "center",
    });
  } else if (f.phase === "aim") {
    toyText(p, "Move to aim · Click to launch", W / 2, H / 2, text, {
      size: 20,
      align: "center",
    });
  }
});
