// Snake's picture, drawn in its painter worker from the frame game.ts posts.

import {
  drawToyFrames,
  fillRgb,
  strokeRgb,
  toyRect,
  toyText,
} from "../../sdk/lib/toy-shell/draw.ts";
import type { SnakeFrame } from "./snake-frame.ts";

drawToyFrames<SnakeFrame>((p, f) => {
  const { width: W, height: H, cell: CELL, dark } = f;
  const snakeFill = dark ? fillRgb(140, 195, 255, 0.92) : fillRgb(40, 70, 140, 0.88);
  const headFill = dark ? fillRgb(200, 230, 255) : fillRgb(20, 50, 120);
  const ink = dark ? fillRgb(200, 225, 255, 0.98) : fillRgb(40, 60, 120, 0.95);

  if (f.food) {
    const fs = (CELL - 2) * f.pulse;
    p.drawRect(
      f.food[0]! * CELL + (CELL - fs) / 2,
      f.food[1]! * CELL + (CELL - fs) / 2,
      fs,
      fs,
      fillRgb(255, 82, 82),
    );
  }
  f.snake.forEach((s, i) => {
    p.drawRect(
      s[0]! * CELL + 1,
      s[1]! * CELL + 1,
      CELL - 2,
      CELL - 2,
      i === 0 ? headFill : snakeFill,
    );
  });

  // The score panel only on the desktop: a window shows it in its statusbar.
  if (!f.windowed) {
    toyRect(
      p,
      20,
      20,
      180,
      36,
      dark ? fillRgb(20, 30, 50, 0.85) : fillRgb(242, 246, 250, 0.9),
      dark ? strokeRgb(140, 195, 255, 0.6) : strokeRgb(40, 70, 140, 0.55),
    );
    toyText(
      p,
      "SNAKE · SCORE " + f.score,
      32,
      38,
      dark ? fillRgb(200, 225, 255, 0.95) : fillRgb(40, 60, 120, 0.9),
      { size: 20, baseline: "middle" },
    );
  }

  if (f.dead) {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.55) : fillRgb(255, 255, 255, 0.55));
    toyText(p, "GAME OVER", W / 2, H / 2 - 30, ink, { size: 64, align: "center" });
    toyText(p, "Score: " + f.score, W / 2, H / 2 + 16, ink, { size: 28, align: "center" });
    toyText(p, "SPACE to restart  ·  ESC to quit", W / 2, H / 2 + 56, ink, {
      size: 20,
      align: "center",
    });
  } else if (f.paused) {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.4) : fillRgb(255, 255, 255, 0.4));
    toyText(p, "PAUSED", W / 2, H / 2 - 10, ink, { size: 64, align: "center" });
    toyText(p, "SPACE to resume", W / 2, H / 2 + 36, ink, { size: 20, align: "center" });
  }
});
