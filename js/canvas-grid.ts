// Background canvas: blueprint grid lines and the registered-layer hook
// used by wallpapers (Matrix, Sonar, the Crosshair toy, etc.).
//
// Cursor-following feedback — the hovered-cell + neighbour glow, the
// click pulses, the row+column trail, the corner frame, the [W×H]
// label — all live in the Crosshair wallpaper app (js/apps/crosshair/).
// It's an opt-in toy, not core desktop chrome.

import { CELL } from "./state.ts";
import { measureCanvasText, renderCanvasScene } from "../sdk/platform/renderer/dom-renderer.ts";
import { hexColor } from "../sdk/gui/toolkit.ts";
import type {
  CanvasPrimitive,
  CanvasSceneState,
  ThemeColor,
} from "../sdk/platform/renderer/types.ts";
import { onWindowResize } from "../sdk/platform/display.ts";
import {
  onAccentChange,
  onColorSchemeChange,
  prefersDarkMode,
} from "../sdk/platform/preferences.ts";
import { scheduleFrame } from "../sdk/platform/scheduling.ts";
import { verticalScrollOffset, viewport } from "../sdk/platform/viewport.ts";

let W: number, H: number, cols: number, rows: number;
let lastDrawTime = 0;
let dark = prefersDarkMode();

type GridTheme = {
  bg: string;
  minor: number[];
  minorA: number;
  major: number[];
  majorA: number;
  fill: number[];
  crosshair: number[];
  text: number[];
};

function triplet(name: string, fallback: number[]): number[] {
  const raw = document.documentElement
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : "";
  const value = raw.split(/\s+/).map(Number);
  return value.length === 3 && value.every(Number.isFinite) ? value : fallback;
}

function t(): GridTheme {
  const accent = triplet("--c-accent", dark ? [120, 180, 255] : [40, 70, 140]);
  const fg = triplet("--c-fg", dark ? [180, 215, 255] : [40, 60, 120]);
  const bg =
    (document.documentElement &&
      getComputedStyle(document.documentElement).getPropertyValue("--bg-desktop").trim()) ||
    (dark ? "#070e1a" : "#e4ecf5");
  return {
    bg,
    minor: accent,
    minorA: dark ? 0.09 : 0.12,
    major: accent,
    majorA: dark ? 0.14 : 0.18,
    fill: accent,
    crosshair: accent,
    text: fg,
  };
}
function rgba(c: number[], a: number) {
  return { rgb: [c[0], c[1], c[2]] as [number, number, number], opacity: a } satisfies ThemeColor;
}

function resize() {
  const size = viewport();
  W = size.width;
  H = size.height;
  cols = Math.ceil(W / CELL) + 1;
  rows = Math.ceil(H / CELL) + 1;
}

function draw(now: number) {
  const c = t();
  const oY = -(verticalScrollOffset() % CELL);
  const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
  lastDrawTime = now;

  const primitives: CanvasPrimitive[] = [
    {
      type: "rectangle",
      origin: [0, 0],
      size: [W, H],
      fill: hexColor(saverMode ? "#000000" : c.bg),
    },
  ];
  const grid: CanvasPrimitive[] = [];
  for (let x = 0; x <= cols; x++) {
    grid.push({
      type: "line",
      from: [x * CELL + 0.5, 0],
      to: [x * CELL + 0.5, H],
      color: rgba(c.minor, c.minorA),
      width: 0.5,
    });
  }
  for (let y = 0; y <= rows + 1; y++) {
    grid.push({
      type: "line",
      from: [0, y * CELL + oY + 0.5],
      to: [W, y * CELL + oY + 0.5],
      color: rgba(c.minor, c.minorA),
      width: 0.5,
    });
  }
  if (!saverMode) primitives.push(...grid);

  // Registered layers (matrix rain, sonar, crosshair, etc.) paint over
  // grid lines. Anything that wants to draw on the desktop hooks in
  // through registerLayer().
  for (const layer of layers)
    layer({
      add: (...items) => primitives.push(...items),
      measureText: (text, size) => measureCanvasText("grid", text, size),
      theme: c,
      now,
      dt,
      W,
      H,
      CELL,
      oY,
      cols,
      rows,
    });

  const scene: CanvasSceneState = {
    width: W,
    height: H,
    resolution: "device",
    primitives,
  };
  renderCanvasScene("grid", scene);

  frame = null;
  // Only animated layers (wallpapers, savers) need a per-frame loop. The bare
  // grid is static, so it repaints on invalidate() and otherwise stays idle —
  // a full-screen redraw at 60fps for an unchanging grid burned CPU.
  if (layers.length) frame = scheduleFrame(draw);
  else lastDrawTime = 0;
}

let frame: (() => void) | null = null;
function invalidate() {
  if (!frame) frame = scheduleFrame(draw);
}

// Background layers (e.g. matrix rain, crosshair). Each registered fn is
// called once per frame with the shared draw state.
export type GridDrawState = {
  add(...primitives: CanvasPrimitive[]): void;
  measureText(text: string, size: number): number;
  theme: GridTheme;
  now: number;
  dt: number;
  W: number;
  H: number;
  CELL: number;
  oY: number;
  cols: number;
  rows: number;
};
let layers: ((state: GridDrawState) => void)[] = [];
export function registerLayer(fn: (state: GridDrawState) => void) {
  layers.push(fn);
  invalidate();
  return () => {
    layers = layers.filter((l) => l !== fn);
    invalidate();
  };
}

// Saver mode flips two things in draw():
//   1. background fills solid black instead of theme.bg
//   2. grid lines are skipped, leaving only registered layers
// The CSS z-index lift of #grid above page content is handled
// separately by the orchestrator via `body.saver-active`.
let saverMode = false;
export function enterSaverMode() {
  saverMode = true;
  invalidate();
}
export function exitSaverMode() {
  saverMode = false;
  invalidate();
}
export function isSaverMode() {
  return saverMode;
}

onColorSchemeChange(() => {
  dark = prefersDarkMode();
  invalidate();
});
onAccentChange(() => invalidate());
onWindowResize(() => {
  resize();
  invalidate();
});
resize();
invalidate();
