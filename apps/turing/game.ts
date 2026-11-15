// Turing patterns — Gray-Scott reaction-diffusion. Two chemicals U
// and V diffuse and react across the playfield. Obstacle cells (per
// host) are clamped to equilibrium so patterns flow around them.
//
// Wallpaper host: windows/dock/h1 are sinks — patterns rush into newly
// uncovered space when a window moves.
// Windowed-app host: no obstacles, so the entire window is open canvas.

const SIM_SCALE = 4;
const STEPS_PER_FRAME = 8;
const Du = 1.0;
const Dv = 0.5;
const SEED_GRID_COLS = 5;
const SEED_GRID_ROWS = 3;
const SEED_RADIUS = 8;
const CLICK_SEED_RADIUS = 5;

function requiredAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

const PRESETS = [
  { name: "mitosis", F: 0.0367, k: 0.0649 },
  { name: "spots", F: 0.034, k: 0.06 },
  { name: "stripes", F: 0.022, k: 0.051 },
  { name: "maze", F: 0.029, k: 0.057 },
  { name: "worms", F: 0.039, k: 0.058 },
];

import type { ToyHost } from "../../sdk/lib/toy-shell/internal/types.ts";
import type { KeySample } from "../../sdk/platform/input.ts";
import type { CanvasPixels } from "../../sdk/platform/renderer/canvas-values-contract.ts";

export function createGame(host: ToyHost) {
  let paused = false;
  let cancelFrame: (() => void) | null = null;
  let destroyed = false;
  let preset = requiredAt(PRESETS, 0, "Turing pattern preset");
  let cols = 0,
    rows = 0;
  interface Buffers {
    U: Float32Array<ArrayBuffer>;
    V: Float32Array<ArrayBuffer>;
    U2: Float32Array<ArrayBuffer>;
    V2: Float32Array<ArrayBuffer>;
    mask: Uint8Array<ArrayBuffer>;
    imageData: CanvasPixels;
  }
  let buffers: Buffers | null = null;
  function liveBuffers(): Buffers {
    if (!buffers) throw new Error("Turing simulation buffers are not allocated");
    return buffers;
  }

  function allocate() {
    cols = Math.max(2, Math.ceil(host.getWidth() / SIM_SCALE));
    rows = Math.max(2, Math.ceil(host.getHeight() / SIM_SCALE));
    // Resize the canvas's pixel buffer to the sim grid. CSS sizes the
    // canvas element to its container; the browser scales the pixel
    // buffer up, giving the watercolor look. setBacking resets the draw
    // transform (the DPR one the host applied is meaningless here — we
    // write the backing buffer directly); restate identity for clarity.
    host.surface.setBacking(cols, rows);
    const N = cols * rows;
    buffers = {
      imageData: { width: cols, height: rows, data: new Uint8ClampedArray(N * 4) },
      U: new Float32Array(N),
      V: new Float32Array(N),
      U2: new Float32Array(N),
      V2: new Float32Array(N),
      mask: new Uint8Array(N),
    };
  }

  function getSimObstacleRects() {
    return host
      .getObstacleRects()
      .map((r: { left: number; top: number; right: number; bottom: number }) => ({
        left: Math.floor(r.left / SIM_SCALE),
        top: Math.floor(r.top / SIM_SCALE),
        right: Math.ceil(r.right / SIM_SCALE),
        bottom: Math.ceil(r.bottom / SIM_SCALE),
      }));
  }

  function updateMask() {
    const m = liveBuffers().mask;
    m.fill(0);
    const obs = getSimObstacleRects();
    for (const o of obs) {
      const x0 = Math.max(0, o.left);
      const x1 = Math.min(cols, o.right);
      const y0 = Math.max(0, o.top);
      const y1 = Math.min(rows, o.bottom);
      for (let y = y0; y < y1; y++) {
        const row = y * cols;
        for (let x = x0; x < x1; x++) m[row + x] = 1;
      }
    }
  }

  function resetSim() {
    allocate();
    const { U: uArr, V: vArr, U2: u2Arr, V2: v2Arr, mask: m } = liveBuffers();
    uArr.fill(1);
    vArr.fill(0);
    u2Arr.fill(1);
    v2Arr.fill(0);
    updateMask();

    const cellW = cols / SEED_GRID_COLS;
    const cellH = rows / SEED_GRID_ROWS;
    for (let gy = 0; gy < SEED_GRID_ROWS; gy++) {
      for (let gx = 0; gx < SEED_GRID_COLS; gx++) {
        let cx = Math.floor((gx + 0.5) * cellW + (Math.random() - 0.5) * cellW * 0.6);
        let cy = Math.floor((gy + 0.5) * cellH + (Math.random() - 0.5) * cellH * 0.6);
        if (m[cy * cols + cx]) {
          let found = false;
          for (let radius = 1; radius < Math.max(cellW, cellH) && !found; radius++) {
            for (let dy = -radius; dy <= radius && !found; dy++) {
              for (let dx = -radius; dx <= radius && !found; dx++) {
                const nx = cx + dx,
                  ny = cy + dy;
                if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
                if (!m[ny * cols + nx]) {
                  cx = nx;
                  cy = ny;
                  found = true;
                }
              }
            }
          }
          if (!found) continue;
        }
        for (let dy = -SEED_RADIUS; dy <= SEED_RADIUS; dy++) {
          for (let dx = -SEED_RADIUS; dx <= SEED_RADIUS; dx++) {
            if (dx * dx + dy * dy > SEED_RADIUS * SEED_RADIUS) continue;
            const x = cx + dx,
              y = cy + dy;
            if (x < 0 || x >= cols || y < 0 || y >= rows) continue;
            const i = y * cols + x;
            if (m[i]) continue;
            uArr[i] = 0.5;
            vArr[i] = 0.25;
          }
        }
      }
    }
  }

  function step() {
    const F = preset.F;
    const k = preset.k;
    const cols_ = cols,
      rows_ = rows;
    const live = liveBuffers();
    const { U: _U, V: _V, U2: _U2, V2: _V2, mask: _mask } = live;
    for (let y = 1; y < rows_ - 1; y++) {
      const yi = y * cols_;
      const yu = yi - cols_;
      const yd = yi + cols_;
      for (let x = 1; x < cols_ - 1; x++) {
        const i = yi + x;
        if (_mask[i]) {
          _U2[i] = 1;
          _V2[i] = 0;
          continue;
        }
        const u = requiredAt(_U, i, "Turing U cell"),
          v = requiredAt(_V, i, "Turing V cell");
        const lapU =
          0.2 *
            (requiredAt(_U, yi + x - 1, "Turing U neighbor") +
              requiredAt(_U, yi + x + 1, "Turing U neighbor") +
              requiredAt(_U, yu + x, "Turing U neighbor") +
              requiredAt(_U, yd + x, "Turing U neighbor")) +
          0.05 *
            (requiredAt(_U, yu + x - 1, "Turing U neighbor") +
              requiredAt(_U, yu + x + 1, "Turing U neighbor") +
              requiredAt(_U, yd + x - 1, "Turing U neighbor") +
              requiredAt(_U, yd + x + 1, "Turing U neighbor")) -
          u;
        const lapV =
          0.2 *
            (requiredAt(_V, yi + x - 1, "Turing V neighbor") +
              requiredAt(_V, yi + x + 1, "Turing V neighbor") +
              requiredAt(_V, yu + x, "Turing V neighbor") +
              requiredAt(_V, yd + x, "Turing V neighbor")) +
          0.05 *
            (requiredAt(_V, yu + x - 1, "Turing V neighbor") +
              requiredAt(_V, yu + x + 1, "Turing V neighbor") +
              requiredAt(_V, yd + x - 1, "Turing V neighbor") +
              requiredAt(_V, yd + x + 1, "Turing V neighbor")) -
          v;
        const uvv = u * v * v;
        _U2[i] = u + (Du * lapU - uvv + F * (1 - u));
        _V2[i] = v + (Dv * lapV + uvv - (F + k) * v);
      }
    }
    let t;
    t = live.U;
    live.U = live.U2;
    live.U2 = t;
    t = live.V;
    live.V = live.V2;
    live.V2 = t;
  }

  function render() {
    const dark = host.isDark();
    const r = dark ? 150 : 95;
    const g = dark ? 200 : 145;
    const b = dark ? 255 : 220;
    const { imageData, V: v, mask: m } = liveBuffers();
    const data = imageData.data;
    const N: number = v.length;
    const GAIN = 450;
    const ALPHA_CAP = 170;
    for (let i = 0; i < N; i++) {
      const off = i * 4;
      if (m[i]) {
        data[off + 3] = 0;
        continue;
      }
      let a = requiredAt(v, i, "Turing V cell") * GAIN;
      if (a > ALPHA_CAP) a = ALPHA_CAP;
      else if (a < 0) a = 0;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
    host.surface.blitPixels(imageData, 0, 0);
  }

  function loop() {
    if (destroyed) return;
    updateMask();
    if (!paused) {
      for (let s = 0; s < STEPS_PER_FRAME; s++) step();
    }
    render();
    cancelFrame = host.frame(loop);
  }

  function cyclePreset(targetIdx: number) {
    const next = PRESETS[targetIdx];
    if (!next) return;
    preset = next;
    resetSim();
  }

  function seedAt(localX: number, localY: number) {
    const live = buffers;
    if (!live) return false;
    const { U: uArr, V: vArr, mask: m } = live;
    const cx = Math.floor(localX / SIM_SCALE);
    const cy = Math.floor(localY / SIM_SCALE);
    if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) return false;
    if (m[cy * cols + cx]) return false;
    let placed = 0;
    for (let dy = -CLICK_SEED_RADIUS; dy <= CLICK_SEED_RADIUS; dy++) {
      for (let dx = -CLICK_SEED_RADIUS; dx <= CLICK_SEED_RADIUS; dx++) {
        if (dx * dx + dy * dy > CLICK_SEED_RADIUS * CLICK_SEED_RADIUS) continue;
        const x = cx + dx,
          y = cy + dy;
        if (x < 0 || x >= cols || y < 0 || y >= rows) continue;
        const i = y * cols + x;
        if (m[i]) continue;
        uArr[i] = 0.5;
        vArr[i] = 0.25;
        placed++;
      }
    }
    return placed > 0;
  }

  function pointerToLocal(e: { x: number; y: number }) {
    const r = host.surface.clientRect();
    // Map CSS pixels within the canvas's on-screen rect to sim-grid
    // coordinates (canvas backing buffer is cols × rows pixels).
    return {
      x: ((e.x - r.left) / r.width) * host.getWidth(),
      y: ((e.y - r.top) / r.height) * host.getHeight(),
    };
  }

  host.registerKeyHandler("turing", (k: KeySample) => {
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (k.inText) return false;
    if (k.key === " ") {
      paused = !paused;
      return true;
    }
    if (k.key === "r" || k.key === "R") {
      resetSim();
      return true;
    }
    if (k.key >= "1" && k.key <= "5") {
      const idx = +k.key - 1;
      if (idx < PRESETS.length) {
        cyclePreset(idx);
        return true;
      }
    }
    return false;
  });

  // Wallpaper host wires click at document capture-phase (the canvas is
  // pointer-events:none); returning true suppresses the desktop's own click
  // when we seeded a cell.
  host.onClick((e) => {
    const p = pointerToLocal(e);
    return seedAt(p.x, p.y);
  });

  host.onResize(() => {
    if (!destroyed) resetSim();
  });

  resetSim();
  cancelFrame = host.frame(loop);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (cancelFrame) {
        cancelFrame();
        cancelFrame = null;
      }
      buffers = null;
    },
  };
}
