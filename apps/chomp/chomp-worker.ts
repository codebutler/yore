// Chomp's picture, drawn in its painter worker from the frame game.ts posts.

import {
  drawToyFrames,
  fillRgb,
  strokeRgb,
  toyRect,
  toyText,
} from "../../sdk/lib/toy-shell/draw.ts";
import { CHOMPER_R, GHOST_R, PELLET_INSET, PELLET_SIZE, type ChompFrame } from "./chomp-frame.ts";

drawToyFrames<ChompFrame>((p, f) => {
  const { width: W, height: H, cell: GCELL, dark } = f;
  const chomperFill = fillRgb(255, 220, 60, 0.95);
  const ghostFill = dark ? fillRgb(255, 110, 110, 0.92) : fillRgb(200, 60, 60, 0.9);
  const pelletFill = dark ? fillRgb(110, 180, 245, 0.4) : fillRgb(50, 95, 175, 0.4);
  const ink = dark ? fillRgb(200, 225, 255, 0.95) : fillRgb(40, 60, 120, 0.9);

  for (let i = 0; i + 1 < f.pellets.length; i += 2) {
    p.drawRect(
      f.pellets[i]! * GCELL + PELLET_INSET,
      f.pellets[i + 1]! * GCELL + PELLET_INSET,
      PELLET_SIZE,
      PELLET_SIZE,
      pelletFill,
    );
  }

  p.drawCircle(f.chomper[0]!, f.chomper[1]!, CHOMPER_R, chomperFill);
  for (let i = 0; i + 1 < f.ghosts.length; i += 2) {
    p.drawCircle(f.ghosts[i]!, f.ghosts[i + 1]!, GHOST_R, ghostFill);
  }

  // The score panel only on the desktop: a window shows it in its statusbar.
  if (!f.windowed) {
    toyRect(
      p,
      20,
      20,
      260,
      36,
      dark ? fillRgb(20, 30, 50, 0.85) : fillRgb(242, 246, 250, 0.9),
      dark ? strokeRgb(140, 195, 255, 0.6) : strokeRgb(40, 70, 140, 0.55),
    );
    toyText(p, "CHOMP · " + f.score + " / " + f.total, 32, 38, ink, {
      size: 20,
      baseline: "middle",
    });
  }

  if (f.phase === "gameover" || f.phase === "won") {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.55) : fillRgb(255, 255, 255, 0.55));
    toyText(p, f.phase === "won" ? "CLEARED!" : "GAME OVER", W / 2, H / 2 - 30, ink, {
      size: 64,
      align: "center",
    });
    toyText(p, "Score: " + f.score, W / 2, H / 2 + 16, ink, { size: 28, align: "center" });
    toyText(p, "Space to restart  ·  ESC to quit", W / 2, H / 2 + 56, ink, {
      size: 20,
      align: "center",
    });
  } else if (f.paused) {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.4) : fillRgb(255, 255, 255, 0.4));
    toyText(p, "PAUSED", W / 2, H / 2 - 10, ink, { size: 64, align: "center" });
    toyText(p, "SPACE to resume", W / 2, H / 2 + 36, ink, { size: 20, align: "center" });
  }
});
