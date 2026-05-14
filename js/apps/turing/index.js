// Turing patterns — Gray-Scott reaction-diffusion as a wallpaper. Two
// chemicals U and V diffuse and react across the open desktop. Windows
// act as chemical sinks: any sim cell overlapping a window/dock/h1 is
// clamped to equilibrium (U=1, V=0) every step, so patterns flow around
// them and rush into newly-uncovered space when a window moves.
//
// Update rule (forward-Euler, Karl Sims 9-point weighted Laplacian):
//   dU/dt = Du·∇²U − UV² + F(1 − U)
//   dV/dt = Dv·∇²V + UV² − (F + k)V
// The 9-point stencil with weights (center −1, edges 0.2, corners 0.05)
// is what the standard (F, k) presets below were tuned against; a naïve
// 5-point sum + 4×center stencil is unstable at Du=1.0 with dt=1.
// Different (F, k) pairs produce dramatically different visual regimes;
// see PRESETS below. Default is "mitosis", where blobs grow + split.
//
// Sim grid is coarser than the screen (SIM_SCALE px per cell). We render
// at that resolution and let the browser interpolate the canvas upward
// via CSS — gives a soft watercolor feel and keeps the cell budget down.

const OBSTACLE_SELECTORS = [
  'cb-window:not(.minimized)',
  'cb-dock',
  'cb-dock-icon:not([empty])',
  '#content > h1',
];

const SIM_SCALE = 4;            // px per sim cell — 4 keeps a 1440×900 viewport under ~80k cells
const STEPS_PER_FRAME = 8;      // sim iterations per RAF; controls evolution speed
const Du = 1.0;
const Dv = 0.5;
const SEED_GRID_COLS = 5;       // seeds laid out on a jittered grid — guarantees coverage
const SEED_GRID_ROWS = 3;
const SEED_RADIUS = 8;
const CLICK_SEED_RADIUS = 5;    // smaller so each desktop click is a brush dab, not a flood

// Each preset is a (F, k) point in parameter space. Names match the
// canonical Gray-Scott "zoo" — well-charted regions of the parameter
// plane that produce visually distinct families of patterns.
const PRESETS = [
  { name: 'mitosis', F: 0.0367, k: 0.0649 },  // cells grow and divide
  { name: 'spots',   F: 0.0340, k: 0.0600 },  // crystalline dot lattice
  { name: 'stripes', F: 0.0220, k: 0.0510 },  // labyrinthine bands
  { name: 'maze',    F: 0.0290, k: 0.0570 },  // dense corridors
  { name: 'worms',   F: 0.0390, k: 0.0580 },  // fingerprint whorls
];

import { pushHandler, isTextInput } from '../../keyboard.js';

let active = false;
let paused = false;
let canvas = null;
let ctx = null;
let imageData = null;
let rafId = null;
let unregisterKey = null;
let onClick = null;
let onResize = null;

let preset = PRESETS[0];
let cols = 0, rows = 0;
let U = null;
let V = null;
let U2 = null;
let V2 = null;
let mask = null;                // Uint8Array; 1 = wall (clamped), 0 = open

export function startTuring() {
  if (active) return;
  active = true;
  buildCanvas();
  resetSim();
  attach();
  rafId = requestAnimationFrame(loop);
}

export function stopTuring() {
  if (!active) return;
  active = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  detach();
  if (canvas) { canvas.remove(); canvas = null; }
  ctx = null;
  U = V = U2 = V2 = mask = imageData = null;
}

export function isTuringActive() { return active; }

function buildCanvas() {
  canvas = document.createElement('canvas');
  canvas.id = 'turing-canvas';
  // pointer-events: none so windows remain draggable. Patterns sit on
  // top of the desktop but become transparent over windows because the
  // sink mask zeroes V there.
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:10000;pointer-events:none';
  document.body.appendChild(canvas);
}

function allocate() {
  cols = Math.max(2, Math.ceil(window.innerWidth / SIM_SCALE));
  rows = Math.max(2, Math.ceil(window.innerHeight / SIM_SCALE));
  canvas.width = cols;
  canvas.height = rows;
  ctx = canvas.getContext('2d');
  imageData = ctx.createImageData(cols, rows);
  const N = cols * rows;
  U = new Float32Array(N);
  V = new Float32Array(N);
  U2 = new Float32Array(N);
  V2 = new Float32Array(N);
  mask = new Uint8Array(N);
}

function getObstacleRects() {
  const out = [];
  for (const sel of OBSTACLE_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      out.push({
        left:   Math.floor(r.left   / SIM_SCALE),
        top:    Math.floor(r.top    / SIM_SCALE),
        right:  Math.ceil (r.right  / SIM_SCALE),
        bottom: Math.ceil (r.bottom / SIM_SCALE),
      });
    }
  }
  return out;
}

function updateMask() {
  mask.fill(0);
  const obs = getObstacleRects();
  for (const o of obs) {
    const x0 = Math.max(0, o.left);
    const x1 = Math.min(cols, o.right);
    const y0 = Math.max(0, o.top);
    const y1 = Math.min(rows, o.bottom);
    for (let y = y0; y < y1; y++) {
      const row = y * cols;
      for (let x = x0; x < x1; x++) mask[row + x] = 1;
    }
  }
}

function resetSim() {
  allocate();
  // Equilibrium everywhere: U=1, V=0. Without seeds the system stays
  // dead, so we splat a few circular patches of V to kick it off.
  U.fill(1);
  V.fill(0);
  U2.fill(1);
  V2.fill(0);
  updateMask();

  // Stratified seeds — one per cell in a SEED_GRID_COLS × SEED_GRID_ROWS
  // layout with random jitter. Random uniform sampling was too sparse to
  // guarantee that every open region of the desktop received a starter.
  const cellW = cols / SEED_GRID_COLS;
  const cellH = rows / SEED_GRID_ROWS;
  for (let gy = 0; gy < SEED_GRID_ROWS; gy++) {
    for (let gx = 0; gx < SEED_GRID_COLS; gx++) {
      let cx = Math.floor((gx + 0.5) * cellW + (Math.random() - 0.5) * cellW * 0.6);
      let cy = Math.floor((gy + 0.5) * cellH + (Math.random() - 0.5) * cellH * 0.6);
      // If the chosen point is under a window, walk outward to find an
      // open neighbour rather than dropping the seed entirely — keeps
      // coverage uniform across the desktop.
      if (mask[cy * cols + cx]) {
        let found = false;
        for (let radius = 1; radius < Math.max(cellW, cellH) && !found; radius++) {
          for (let dy = -radius; dy <= radius && !found; dy++) {
            for (let dx = -radius; dx <= radius && !found; dx++) {
              const nx = cx + dx, ny = cy + dy;
              if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
              if (!mask[ny * cols + nx]) { cx = nx; cy = ny; found = true; }
            }
          }
        }
        if (!found) continue;
      }
      for (let dy = -SEED_RADIUS; dy <= SEED_RADIUS; dy++) {
        for (let dx = -SEED_RADIUS; dx <= SEED_RADIUS; dx++) {
          if (dx * dx + dy * dy > SEED_RADIUS * SEED_RADIUS) continue;
          const x = cx + dx, y = cy + dy;
          if (x < 0 || x >= cols || y < 0 || y >= rows) continue;
          const i = y * cols + x;
          if (mask[i]) continue;
          U[i] = 0.5;
          V[i] = 0.25;
        }
      }
    }
  }
}

// One forward-Euler step. Writes U2/V2; caller swaps buffers. The
// Laplacian is a 9-point weighted stencil — edges contribute 0.2,
// corners 0.05, center −1 (sums to zero on a uniform field). That
// scaling keeps the diffusion term small enough for dt=1 to remain
// stable with Du=1.0.
function step() {
  const F = preset.F;
  const k = preset.k;
  const cols_ = cols, rows_ = rows;
  const _U = U, _V = V, _U2 = U2, _V2 = V2, _mask = mask;
  for (let y = 1; y < rows_ - 1; y++) {
    const yi = y * cols_;
    const yu = yi - cols_;
    const yd = yi + cols_;
    for (let x = 1; x < cols_ - 1; x++) {
      const i = yi + x;
      if (_mask[i]) { _U2[i] = 1; _V2[i] = 0; continue; }
      const u = _U[i], v = _V[i];
      const lapU =
        0.2  * (_U[yi + x - 1] + _U[yi + x + 1] + _U[yu + x] + _U[yd + x]) +
        0.05 * (_U[yu + x - 1] + _U[yu + x + 1] + _U[yd + x - 1] + _U[yd + x + 1]) -
        u;
      const lapV =
        0.2  * (_V[yi + x - 1] + _V[yi + x + 1] + _V[yu + x] + _V[yd + x]) +
        0.05 * (_V[yu + x - 1] + _V[yu + x + 1] + _V[yd + x - 1] + _V[yd + x + 1]) -
        v;
      const uvv = u * v * v;
      _U2[i] = u + (Du * lapU - uvv + F * (1 - u));
      _V2[i] = v + (Dv * lapV + uvv - (F + k) * v);
    }
  }
  let t;
  t = U;  U  = U2;  U2  = t;
  t = V;  V  = V2;  V2  = t;
}

function render() {
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  // Lighter than the raw --c-accent token so saturated patches don't
  // read as ink blots. The pattern should feel like watercolor over the
  // existing page, not a separate solid layer.
  const r = isDark ? 150 : 95;
  const g = isDark ? 200 : 145;
  const b = isDark ? 255 : 220;
  const data = imageData.data;
  const N = V.length;
  // V values in active regions hit ~0.3-0.4. Capping alpha well below
  // 255 keeps the pattern translucent — the desktop grid + watermark
  // still show through underneath, which sells the "stain spreading on
  // paper" feel.
  const GAIN = 450;
  const ALPHA_CAP = 170;
  for (let i = 0; i < N; i++) {
    const off = i * 4;
    if (mask[i]) { data[off + 3] = 0; continue; }
    let a = V[i] * GAIN;
    if (a > ALPHA_CAP) a = ALPHA_CAP;
    else if (a < 0) a = 0;
    data[off    ] = r;
    data[off + 1] = g;
    data[off + 2] = b;
    data[off + 3] = a;
  }
  ctx.putImageData(imageData, 0, 0);
}

function loop() {
  if (!active) return;
  updateMask();
  if (!paused) {
    for (let s = 0; s < STEPS_PER_FRAME; s++) step();
  }
  render();
  rafId = requestAnimationFrame(loop);
}

function cyclePreset(targetIdx) {
  preset = PRESETS[targetIdx];
  resetSim();
}

// Drop a circular V-patch at (clientX, clientY). Used by click-to-seed
// so the user can paint new pattern fronts onto the desktop. Returns
// true if a seed was actually planted (i.e. the click landed in open
// space) so the caller can decide whether to consume the event.
function seedAt(clientX, clientY) {
  if (!U) return false;
  const cx = Math.floor(clientX / SIM_SCALE);
  const cy = Math.floor(clientY / SIM_SCALE);
  if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) return false;
  if (mask[cy * cols + cx]) return false;             // landed under a window
  let placed = 0;
  for (let dy = -CLICK_SEED_RADIUS; dy <= CLICK_SEED_RADIUS; dy++) {
    for (let dx = -CLICK_SEED_RADIUS; dx <= CLICK_SEED_RADIUS; dx++) {
      if (dx * dx + dy * dy > CLICK_SEED_RADIUS * CLICK_SEED_RADIUS) continue;
      const x = cx + dx, y = cy + dy;
      if (x < 0 || x >= cols || y < 0 || y >= rows) continue;
      const i = y * cols + x;
      if (mask[i]) continue;
      U[i] = 0.5;
      V[i] = 0.25;
      placed++;
    }
  }
  return placed > 0;
}

function attach() {
  unregisterKey = pushHandler('turing', (e) => {
    if (e.key === 'Escape') { stopTuring(); return true; }
    if (isTextInput(e)) return false;
    if (e.key === ' ') { paused = !paused; return true; }
    if (e.key === 'r' || e.key === 'R') { resetSim(); return true; }
    if (e.key >= '1' && e.key <= '5') {
      const idx = +e.key - 1;
      if (idx < PRESETS.length) { cyclePreset(idx); return true; }
    }
    return false;
  });
  // Capture-phase: lets us intercept clicks before the desktop's own
  // listeners. Clicks landing on a window pass through (seedAt returns
  // false, we don't preventDefault) so the window still behaves
  // normally.
  onClick = (e) => {
    if (e.button !== 0) return;
    if (seedAt(e.clientX, e.clientY)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  onResize = () => resetSim();
  document.addEventListener('click', onClick, true);
  window.addEventListener('resize', onResize);
}

function detach() {
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  document.removeEventListener('click', onClick, true);
  window.removeEventListener('resize', onResize);
  onClick = onResize = null;
}
