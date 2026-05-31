// Background canvas: blueprint grid lines and the registered-layer hook
// used by wallpapers (Matrix, Sonar, the Crosshair toy, etc.).
//
// Cursor-following feedback — the hovered-cell + neighbour glow, the
// click pulses, the row+column trail, the corner frame, the [W×H]
// label — all live in the Crosshair wallpaper app (js/apps/crosshair/).
// It's an opt-in toy, not core desktop chrome.

import { CELL } from "./state.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// #grid is the <canvas> element this module attaches to (declared in
// index.html). Absorbed at module load from the deleted css/base.css so the
// owner module declares the chrome it manages.
injectGlobalCss(`
canvas#grid { position: fixed; top: 0; left: 0; z-index: var(--z-background); }
`);

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("grid"));
const ctx = canvas.getContext("2d");

let W, H, cols, rows;
let lastDrawTime = 0;
let dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
let dpr = window.devicePixelRatio || 1;

const theme = {
  light: {
    bg: "#e4ecf5",
    minor: [60, 110, 180],
    minorA: 0.12,
    major: [50, 95, 160],
    majorA: 0.18,
    fill: [30, 70, 150],
    crosshair: [40, 80, 160],
    text: [60, 100, 170],
  },
  dark: {
    bg: "#070e1a",
    minor: [70, 145, 230],
    minorA: 0.09,
    major: [80, 160, 245],
    majorA: 0.14,
    fill: [90, 170, 255],
    crosshair: [100, 185, 255],
    text: [70, 140, 220],
  },
};

function t() {
  return dark ? theme.dark : theme.light;
}
function rgba(c, a) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function resize() {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = W + "px";
  canvas.style.height = H + "px";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cols = Math.ceil(W / CELL) + 1;
  rows = Math.ceil(H / CELL) + 1;
}

function draw(now) {
  const c = t();
  const oY = -(window.scrollY % CELL);
  const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
  lastDrawTime = now;

  if (saverMode) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    if (layers.length) {
      for (const layer of layers) {
        layer({ ctx, theme: c, now, dt, W, H, CELL, oY, cols, rows });
      }
    }
    requestAnimationFrame(draw);
    return;
  }

  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, W, H);

  // Grid lines
  ctx.strokeStyle = rgba(c.minor, c.minorA);
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let x = 0; x <= cols; x++) {
    ctx.moveTo(x * CELL + 0.5, 0);
    ctx.lineTo(x * CELL + 0.5, H);
  }
  for (let y = 0; y <= rows + 1; y++) {
    ctx.moveTo(0, y * CELL + oY + 0.5);
    ctx.lineTo(W, y * CELL + oY + 0.5);
  }
  ctx.stroke();

  // Registered layers (matrix rain, sonar, crosshair, etc.) paint over
  // grid lines. Anything that wants to draw on the desktop hooks in
  // through registerLayer().
  if (layers.length) {
    for (const layer of layers) {
      layer({ ctx, theme: c, now, dt, W, H, CELL, oY, cols, rows });
    }
  }

  requestAnimationFrame(draw);
}

// Background layers (e.g. matrix rain, crosshair). Each registered fn is
// called once per frame with the shared draw state.
let layers = [];
export function registerLayer(fn) {
  layers.push(fn);
  return () => {
    layers = layers.filter((l) => l !== fn);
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
}
export function exitSaverMode() {
  saverMode = false;
}
export function isSaverMode() {
  return saverMode;
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  dark = e.matches;
});

window.addEventListener("resize", resize);
resize();
requestAnimationFrame(draw);
