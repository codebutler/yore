// LCD canvas renderer. The canvas is a fixed 48×32 logical pixels —
// drawn at 1:1 here and scaled up by CSS (image-rendering: pixelated).
// One full draw fits inside a frame so we just call drawLCD(...) for
// every redraw instead of incremental dirty-rect work.
//
// Layout (Y is pixels from top):
//   y 0..6   icon strip (8 icons across, ~6×6 each, 6px tall)
//   y 7      thin separator line
//   y 8..23  pet sprite area (16px tall) — sprite is 16×16 centered horizontally
//   y 24..31 status row: poops left-aligned, attention "!" right-aligned
//
// The currently-selected top-strip icon is drawn inverted so it pops.

import { ICONS, spriteFor, SPR_POOP } from "./sprites.ts";
import { displayHunger, displayHappy, getState } from "./state.ts";
import { getMenu } from "./menu.ts";
import { getMinigame } from "./minigame.ts";
import { drawGraveyardScreen } from "./graveyard.ts";

// Parse an ASCII-art block into 0/1 rows ("#" = ink, anything else = off).
// Same shape as sprites.js — duplicated rather than imported to keep this
// module standalone for the tiny digit/letter/arrow glyphs below.
function px(rows: any[]) {
  return rows.map((row: string) => row.split("").map((c: string) => (c === "#" ? 1 : 0)));
}

// LCD logical resolution.
const LCD_W = 48;
const LCD_H = 32;

// Colors: ink dark + LCD-glow transparent (the CSS .tama-screen-glow shows
// through where we don't paint).
const INK = "#222";

// Frame alternation cadence for the two-frame idle animation.
const FRAME_PERIOD_MS = 600;

let rafId: number = null;

// Draw a 2D-array sprite at (x, y). `invert` swaps on/off so the selected
// icon appears as a dark block with light glyph.
function blit(ctx: { fillRect: (arg0: any, arg1: any, arg2: number, arg3: number) => void; }, sprite: string | any[], x: number, y: number, invert = false) {
  if (!sprite) return;
  for (let row = 0; row < sprite.length; row++) {
    const r = sprite[row];
    for (let col = 0; col < r.length; col++) {
      const on = r[col] === 1;
      if (invert ? !on : on) ctx.fillRect(x + col, y + row, 1, 1);
    }
  }
}

// Single full LCD render. Pure function of (state, frameToggle).
export function drawLCD(canvas: HTMLCanvasElement, state: { poops: any; attention: any; asleep: any; lightsOn: any; }, now = Date.now()) {
  if (!canvas || !state) return;
  const ctx = canvas.getContext("2d");
  // Clear: leave the green LCD glow showing through transparent pixels.
  ctx.clearRect(0, 0, LCD_W, LCD_H);
  ctx.fillStyle = INK;

  // ── Top icon strip ───────────────────────────────────────────────────
  drawIconStrip(ctx, state);

  // Optional: thin separator between strip and play area.
  // ctx.fillRect(0, 7, LCD_W, 1);

  // ── Mini-game overlay takes the whole play area ──────────────────────
  const mg = getMinigame();
  if (mg.active) {
    drawMinigame(ctx, mg);
    return;
  }

  // ── Stats screen overlay (when STATS icon was selected with B) ───────
  if (getMenu().screen === "stats") {
    drawStats(ctx, state);
    return;
  }

  // ── Graveyard overlay ────────────────────────────────────────────────
  if (getMenu().screen === "graveyard") {
    drawGraveyard(ctx, state);
    return;
  }

  // ── Pet sprite (idle animation) ──────────────────────────────────────
  const frames = spriteFor(state, now);
  const useB = Math.floor(now / FRAME_PERIOD_MS) % 2 === 1;
  const sprite = useB ? frames.b : frames.a;
  // Sprite is 16×16, center horizontally in the 48px LCD.
  blit(ctx, sprite, 16, 9);

  // ── Bottom status row ────────────────────────────────────────────────
  // Poops: up to 3 small piles along the bottom-left.
  const poopCount = Math.min(3, state.poops || 0);
  for (let i = 0; i < poopCount; i++) {
    blit(ctx, SPR_POOP, i * 9, 24);
  }
  // Attention "!" in the bottom-right when the pet wants something. Two
  // pixels wide, blinks at ~2Hz.
  if (state.attention && Math.floor(now / 500) % 2 === 0) {
    ctx.fillRect(LCD_W - 3, 24, 2, 5);
    ctx.fillRect(LCD_W - 3, 30, 2, 2);
  }

  // ── Lights-off overlay ───────────────────────────────────────────────
  // When the pet is asleep AND user turned the lights off, dim the play
  // area with a 50% checkerboard. Sleep Zzz still visible through it.
  if (state.asleep && !state.lightsOn) {
    for (let y = 8; y < 24; y++) {
      for (let x = 0; x < LCD_W; x++) {
        if ((x + y) % 2 === 0) ctx.fillRect(x, y, 1, 1);
      }
    }
  }
}

function drawIconStrip(ctx: { fillRect: (arg0: number, arg1: number, arg2: number, arg3: number) => void; }, state: { attention: any; }) {
  const menu = getMenu();
  for (let i = 0; i < ICONS.length; i++) {
    const x = i * 6;
    const selected = i === menu.cursor && menu.screen === "icons";
    if (selected) {
      // Highlight box behind selected icon.
      ctx.fillRect(x, 0, 6, 6);
      // Punch the glyph out by inverting.
      blit(ctx, ICONS[i].icon, x, 0, true);
    } else {
      // Attention icon flashes when the pet needs something.
      const isAttn = ICONS[i].id === "attention";
      if (isAttn && state.attention && Math.floor(Date.now() / 400) % 2 === 0) {
        ctx.fillRect(x, 0, 6, 6);
        blit(ctx, ICONS[i].icon, x, 0, true);
      } else {
        blit(ctx, ICONS[i].icon, x, 0);
      }
    }
  }
}

// ── Stats overlay ──────────────────────────────────────────────────────
// Tiny readout: hearts for hunger / happy, weight number, age in pet-days.
function drawStats(ctx: any, state: { weight: any; bornAt: number; }) {
  // Hunger row: 4 cells, filled = full.
  drawHearts(ctx, 1, 9, displayHunger(state));
  drawHearts(ctx, 1, 16, displayHappy(state));
  // Weight: tiny number on the right side.
  drawNumber(ctx, state.weight, 30, 9);
  // Age in days: floor((now - bornAt) / day).
  const days = Math.floor((Date.now() - state.bornAt) / 86400000);
  drawNumber(ctx, days, 30, 16);
  // Small letters labeling rows.
  blit(ctx, LETTER_H, 25, 9);
  blit(ctx, LETTER_HEART, 25, 16);
}

// Filled / empty hearts row: drawn as 4×4 cells separated by 1px gaps.
function drawHearts(ctx: { fillRect: (arg0: any, arg1: any, arg2: number, arg3: number) => void; }, x: number, y: number, filled: number) {
  for (let i = 0; i < 4; i++) {
    const cx = x + i * 5;
    if (i < filled) {
      // Filled heart-ish square.
      ctx.fillRect(cx, y, 4, 1);
      ctx.fillRect(cx, y + 1, 4, 1);
      ctx.fillRect(cx + 1, y + 2, 2, 1);
    } else {
      // Empty outline.
      ctx.fillRect(cx, y, 4, 1);
      ctx.fillRect(cx, y + 1, 1, 1);
      ctx.fillRect(cx + 3, y + 1, 1, 1);
      ctx.fillRect(cx + 1, y + 2, 1, 1);
      ctx.fillRect(cx + 2, y + 2, 1, 1);
    }
  }
}

// 3×5 digit glyphs for tiny numbers in the stats screen.
const DIGIT = [
  px(["###", "#.#", "#.#", "#.#", "###"]), // 0
  px([".#.", "##.", ".#.", ".#.", "###"]), // 1
  px(["###", "..#", "###", "#..", "###"]), // 2
  px(["###", "..#", "###", "..#", "###"]), // 3
  px(["#.#", "#.#", "###", "..#", "..#"]), // 4
  px(["###", "#..", "###", "..#", "###"]), // 5
  px(["###", "#..", "###", "#.#", "###"]), // 6
  px(["###", "..#", "..#", "..#", "..#"]), // 7
  px(["###", "#.#", "###", "#.#", "###"]), // 8
  px(["###", "#.#", "###", "..#", "###"]), // 9
];

const LETTER_H = px(["#.#", "#.#", "###", "#.#", "#.#"]);

const LETTER_HEART = px(["#.#", "###", "###", ".#.", "..."]);

function drawNumber(ctx: any, n: number, x: number, y: number) {
  const s = String(Math.max(0, Math.min(99, n | 0)));
  for (let i = 0; i < s.length; i++) {
    blit(ctx, DIGIT[s.charCodeAt(i) - 48], x + i * 4, y);
  }
}

// ── Mini-game overlay ──────────────────────────────────────────────────
// State comes from minigame.js. We render: pet sprite + a directional
// arrow on the chosen side once the player has guessed, then a result
// glyph briefly.
function drawMinigame(ctx: { fillRect: (arg0: number, arg1: number, arg2: number, arg3: number) => void; }, mg: { active?: boolean; phase: any; rounds: any; wins: any; losses?: number; facing: any; spriteA: any; resolveAt?: number; endAt?: number; }) {
  // Pet centered.
  const sprite = mg.spriteA;
  if (sprite) blit(ctx, sprite, 16, 9);
  // Direction the pet is actually facing this round — draw as an arrow
  // either above its head (resolved phase) or unknown (guessing phase).
  if (mg.phase === "guess") {
    // Two question marks flanking the pet.
    blit(ctx, Q_MARK, 6, 12);
    blit(ctx, Q_MARK, 38, 12);
  } else if (mg.phase === "resolve" || mg.phase === "result") {
    // Arrow pointing the way the pet actually faced.
    const arrow = mg.facing === "L" ? ARROW_L : ARROW_R;
    const ax = mg.facing === "L" ? 6 : 38;
    blit(ctx, arrow, ax, 12);
  }
  // Score: small dots at the bottom, filled per win.
  for (let i = 0; i < mg.rounds; i++) {
    const dx = 14 + i * 5;
    if (i < mg.wins) ctx.fillRect(dx, 28, 3, 3);
    else {
      ctx.fillRect(dx, 28, 3, 1);
      ctx.fillRect(dx, 30, 3, 1);
    }
  }
}

const Q_MARK = px(["###.", "..#.", ".##.", "....", ".#.."]);
const ARROW_L = px(["..#.", ".##.", "####", ".##.", "..#."]);
const ARROW_R = px([".#..", ".##.", "####", ".##.", ".#.."]);

function drawGraveyard(ctx: any, state: any) {
  drawGraveyardScreen(ctx, state, { blit, drawNumber });
}

// ── rAF loop ───────────────────────────────────────────────────────────
// Drives idle animation while the window is visible. The sim itself
// doesn't depend on this — stats decay even when no rAF is running.

let cachedCanvas: null = null;

export function startRenderLoop(canvas: HTMLCanvasElement) {
  cachedCanvas = canvas;
  if (rafId) return;
  const loop = () => {
    rafId = requestAnimationFrame(loop);
    drawLCD(cachedCanvas, getState());
  };
  rafId = requestAnimationFrame(loop);
}

export function stopRenderLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;
}
