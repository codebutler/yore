// Invaders' picture, drawn in its painter worker from the frame game.ts posts.

import type { Paint, Painter } from "../../sdk/gui/drawing.ts";
import {
  drawToyFrames,
  fillRgb,
  strokeRgb,
  toyRect,
  toyText,
} from "../../sdk/lib/toy-shell/draw.ts";
import { BOMB_H, BOMB_W, BULLET_H, BULLET_W, PIXEL, type InvadersFrame } from "./invaders-frame.ts";

const SPRITE_ALIEN_A0 = [
  "..XXXX..",
  ".XXXXXX.",
  "XXX.XXXX",
  "XXXXXXXX",
  "..X..X..",
  ".X.XX.X.",
  "X.X..X.X",
  ".X....X.",
];
const SPRITE_ALIEN_A1 = [
  "..XXXX..",
  ".XXXXXX.",
  "XXX.XXXX",
  "XXXXXXXX",
  "..X..X..",
  ".XX..XX.",
  "X.XXXX.X",
  ".X....X.",
];
const SPRITE_ALIEN_B0 = [
  "...XX...",
  "..XXXX..",
  ".XXXXXX.",
  "XX.XX.XX",
  "XXXXXXXX",
  ".X.XX.X.",
  "X.X..X.X",
  ".X....X.",
];
const SPRITE_ALIEN_B1 = [
  "...XX...",
  "..XXXX..",
  ".XXXXXX.",
  "XX.XX.XX",
  "XXXXXXXX",
  ".XX..XX.",
  "X..XX..X",
  "X.X..X.X",
];
/** By invadersAlienSprite: type A's two frames, then type B's. */
const ALIEN_SPRITES = [SPRITE_ALIEN_A0, SPRITE_ALIEN_A1, SPRITE_ALIEN_B0, SPRITE_ALIEN_B1];
const SPRITE_SHIP = ["....X....", "....X....", "..XXXXX..", "XXXXXXXXX", "XXXXXXXXX"];

function drawSprite(
  p: Painter,
  sprite: readonly string[],
  x: number,
  y: number,
  scale: number,
  fill: Paint,
): void {
  for (let row = 0; row < sprite.length; row++) {
    const line = sprite[row]!;
    for (let col = 0; col < line.length; col++) {
      if (line[col] === "X") p.drawRect(x + col * scale, y + row * scale, scale, scale, fill);
    }
  }
}

drawToyFrames<InvadersFrame>((p, f) => {
  const { width: W, height: H, dark } = f;
  const accent = dark ? fillRgb(220, 240, 255) : fillRgb(20, 50, 120);
  const accentDim = dark ? fillRgb(220, 240, 255, 0.55) : fillRgb(20, 50, 120, 0.55);
  const text = dark ? fillRgb(200, 225, 255, 0.95) : fillRgb(40, 60, 120, 0.9);

  for (let i = 0; i < f.aliens.length; i += 3) {
    drawSprite(p, ALIEN_SPRITES[f.aliens[i + 2]!]!, f.aliens[i]!, f.aliens[i + 1]!, PIXEL, accent);
  }
  if (f.ship) drawSprite(p, SPRITE_SHIP, f.ship[0]!, f.ship[1]!, PIXEL, accent);

  for (let i = 0; i < f.bullets.length; i += 2) {
    p.drawRect(f.bullets[i]!, f.bullets[i + 1]!, BULLET_W, BULLET_H, accent);
  }
  for (let i = 0; i < f.bombs.length; i += 2) {
    p.drawRect(f.bombs[i]!, f.bombs[i + 1]!, BOMB_W, BOMB_H, accent);
  }

  for (let i = 0; i < f.explosions.length; i += 3) {
    const x = f.explosions[i]!;
    const y = f.explosions[i + 1]!;
    const k = f.explosions[i + 2]!;
    const r = 4 + k * 22;
    const fill = dark ? fillRgb(220, 240, 255, 0.7 * (1 - k)) : fillRgb(20, 50, 120, 0.7 * (1 - k));
    for (let j = 0; j < 6; j++) {
      const a = (j / 6) * Math.PI * 2;
      p.drawRect(x + Math.cos(a) * r - 1.5, y + Math.sin(a) * r - 1.5, 3, 3, fill);
    }
  }

  // Score panel + lives glyphs on the desktop only: a window shows them in
  // its statusbar.
  if (!f.windowed) {
    toyRect(
      p,
      20,
      20,
      280,
      36,
      dark ? fillRgb(20, 30, 50, 0.85) : fillRgb(242, 246, 250, 0.9),
      dark ? strokeRgb(140, 195, 255, 0.6) : strokeRgb(40, 70, 140, 0.55),
    );
    toyText(p, "INVADERS · SCORE " + f.score, 32, 38, text, { size: 20, baseline: "middle" });
    for (let i = 0; i < f.lives; i++) {
      drawSprite(p, SPRITE_SHIP, W - 36 - i * 26, 28, 2, accentDim);
    }
  }

  if (f.phase === "gameover" || f.phase === "won") {
    p.drawRect(0, 0, W, H, dark ? fillRgb(0, 0, 0, 0.55) : fillRgb(255, 255, 255, 0.55));
    toyText(p, f.phase === "won" ? "EARTH SAVED" : "GAME OVER", W / 2, H / 2 - 30, text, {
      size: 64,
      align: "center",
    });
    toyText(p, "Score: " + f.score, W / 2, H / 2 + 16, text, { size: 28, align: "center" });
    toyText(p, "Click to restart  ·  ESC to quit", W / 2, H / 2 + 56, text, {
      size: 20,
      align: "center",
    });
  }
});
