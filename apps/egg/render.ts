// Egg's 48×32 LCD pixel-grid builder. Application state becomes a flat list
// of fixed-colour rectangles, rasterized and blitted — the whole picture is
// an LCD's on/off cells, so it needs no drawing thread (sdk/std/pixel.ts's
// rasterizeRects) rather than a Painter.

import { rgbColor as rgb, type LcdDevice } from "../../sdk/gui/toolkit.ts";
import { ICONS, spriteFor, SPR_POOP } from "./sprites.ts";
import { displayHunger, displayHappy, type EggState } from "./state.ts";
import { getMenu } from "./menu.ts";
import { getMinigame } from "./minigame.ts";
import { drawGraveyardScreen, type PixelWriter } from "./graveyard.ts";
import { blitCanvasPixels } from "../../sdk/gui/canvas-surface.ts";
import { rasterizeRects, type PixelRect } from "../../sdk/std/pixel.ts";

function px(rows: string[]): number[][] {
  return rows.map((row) => row.split("").map((cell) => (cell === "#" ? 1 : 0)));
}

const LCD_W = 48;
const LCD_H = 32;
const INK = rgb(34, 34, 34);
const FRAME_PERIOD_MS = 600;

interface SceneWriter extends PixelWriter {
  readonly rects: PixelRect[];
}

function sceneWriter(): SceneWriter {
  const rects: PixelRect[] = [];
  return {
    rects,
    rect(x, y, width, height) {
      rects.push({ x, y, width, height, color: INK });
    },
  };
}

function blit(
  writer: PixelWriter,
  sprite: number[][] | null,
  x: number,
  y: number,
  invert = false,
): void {
  if (!sprite) return;
  for (let row = 0; row < sprite.length; row++) {
    const cells = sprite[row];
    for (let col = 0; col < cells.length; col++) {
      const on = cells[col] === 1;
      if (invert ? !on : on) writer.rect(x + col, y + row, 1, 1);
    }
  }
}

export function lcdScene(state: EggState | null, now = Date.now()): PixelRect[] {
  if (!state) return [];
  const writer = sceneWriter();

  drawIconStrip(writer, state, now);

  const minigame = getMinigame();
  if (minigame.active) {
    drawMinigame(writer, minigame);
    return writer.rects;
  }

  if (getMenu().screen === "stats") {
    drawStats(writer, state, now);
    return writer.rects;
  }

  if (getMenu().screen === "graveyard") {
    drawGraveyard(writer, state);
    return writer.rects;
  }

  const frames = spriteFor(state, now);
  const sprite = Math.floor(now / FRAME_PERIOD_MS) % 2 === 1 ? frames.b : frames.a;
  blit(writer, sprite, 16, 9);

  const poopCount = Math.min(3, state.poops || 0);
  for (let index = 0; index < poopCount; index++) blit(writer, SPR_POOP, index * 9, 24);

  if (state.attention && Math.floor(now / 500) % 2 === 0) {
    writer.rect(LCD_W - 3, 24, 2, 5);
    writer.rect(LCD_W - 3, 30, 2, 2);
  }

  if (state.asleep && !state.lightsOn) {
    for (let y = 8; y < 24; y++) {
      for (let x = 0; x < LCD_W; x++) {
        if ((x + y) % 2 === 0) writer.rect(x, y, 1, 1);
      }
    }
  }

  return writer.rects;
}

export function drawLCD(device: LcdDevice, state: EggState | null, now = Date.now()): void {
  blitCanvasPixels(device.screen(), rasterizeRects(LCD_W, LCD_H, lcdScene(state, now)), 0, 0);
}

function drawIconStrip(writer: PixelWriter, state: EggState, now: number): void {
  const menu = getMenu();
  for (let index = 0; index < ICONS.length; index++) {
    const x = index * 6;
    const selected = index === menu.cursor && menu.screen === "icons";
    const flashingAttention =
      ICONS[index].id === "attention" && state.attention && Math.floor(now / 400) % 2 === 0;
    if (selected || flashingAttention) {
      writer.rect(x, 0, 6, 6);
      blit(writer, ICONS[index].icon, x, 0, true);
    } else {
      blit(writer, ICONS[index].icon, x, 0);
    }
  }
}

function drawStats(writer: PixelWriter, state: EggState, now: number): void {
  drawHearts(writer, 1, 9, displayHunger(state));
  drawHearts(writer, 1, 16, displayHappy(state));
  drawNumber(writer, state.weight, 30, 9);
  drawNumber(writer, Math.floor((now - state.bornAt) / 86400000), 30, 16);
  blit(writer, LETTER_H, 25, 9);
  blit(writer, LETTER_HEART, 25, 16);
}

function drawHearts(writer: PixelWriter, x: number, y: number, filled: number): void {
  for (let index = 0; index < 4; index++) {
    const cellX = x + index * 5;
    if (index < filled) {
      writer.rect(cellX, y, 4, 1);
      writer.rect(cellX, y + 1, 4, 1);
      writer.rect(cellX + 1, y + 2, 2, 1);
    } else {
      writer.rect(cellX, y, 4, 1);
      writer.rect(cellX, y + 1, 1, 1);
      writer.rect(cellX + 3, y + 1, 1, 1);
      writer.rect(cellX + 1, y + 2, 1, 1);
      writer.rect(cellX + 2, y + 2, 1, 1);
    }
  }
}

const DIGIT = [
  px(["###", "#.#", "#.#", "#.#", "###"]),
  px([".#.", "##.", ".#.", ".#.", "###"]),
  px(["###", "..#", "###", "#..", "###"]),
  px(["###", "..#", "###", "..#", "###"]),
  px(["#.#", "#.#", "###", "..#", "..#"]),
  px(["###", "#..", "###", "..#", "###"]),
  px(["###", "#..", "###", "#.#", "###"]),
  px(["###", "..#", "..#", "..#", "..#"]),
  px(["###", "#.#", "###", "#.#", "###"]),
  px(["###", "#.#", "###", "..#", "###"]),
];

const LETTER_H = px(["#.#", "#.#", "###", "#.#", "#.#"]);
const LETTER_HEART = px(["#.#", "###", "###", ".#.", "..."]);

function drawNumber(writer: PixelWriter, value: number, x: number, y: number): void {
  const text = String(Math.max(0, Math.min(99, value | 0)));
  for (let index = 0; index < text.length; index++) {
    blit(writer, DIGIT[text.charCodeAt(index) - 48], x + index * 4, y);
  }
}

function drawMinigame(writer: PixelWriter, game: ReturnType<typeof getMinigame>): void {
  if (game.spriteA) blit(writer, game.spriteA, 16, 9);
  if (game.phase === "guess") {
    blit(writer, Q_MARK, 6, 12);
    blit(writer, Q_MARK, 38, 12);
  } else if (game.phase === "resolve" || game.phase === "result") {
    const arrow = game.facing === "L" ? ARROW_L : ARROW_R;
    blit(writer, arrow, game.facing === "L" ? 6 : 38, 12);
  }
  for (let index = 0; index < game.rounds; index++) {
    const x = 14 + index * 5;
    if (index < game.wins) writer.rect(x, 28, 3, 3);
    else {
      writer.rect(x, 28, 3, 1);
      writer.rect(x, 30, 3, 1);
    }
  }
}

const Q_MARK = px(["###.", "..#.", ".##.", "....", ".#.."]);
const ARROW_L = px(["..#.", ".##.", "####", ".##.", "..#."]);
const ARROW_R = px([".#..", ".##.", "####", ".##.", ".#.."]);

function drawGraveyard(writer: PixelWriter, state: EggState): void {
  drawGraveyardScreen(writer, state, { blit, drawNumber });
}
