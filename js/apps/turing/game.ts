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

const PRESETS = [
  { name: "mitosis", F: 0.0367, k: 0.0649 },
  { name: "spots", F: 0.034, k: 0.06 },
  { name: "stripes", F: 0.022, k: 0.051 },
  { name: "maze", F: 0.029, k: 0.057 },
  { name: "worms", F: 0.039, k: 0.058 },
];

import { isTextInput } from "../../keyboard.js";

export function createGame(host: {
  canvas: any;
  isWindowed?: boolean;
  ctx?: CanvasRenderingContext2D | null;
  getWidth: any;
  getHeight: any;
  onResize: any;
  getObstacleRects: any;
  getObstacleCellSet?: (cell: any, selectors: any) => Set<unknown>;
  fillObstacleMask?: (buf: any, cell: any, cols: any, rows: any, selectors: any) => void;
  registerKeyHandler: any;
  addPointerListener: any;
  isDark: any;
  onQuit?: (fn: any) => void;
  teardown?: () => void;
  requestQuit?: any;
}) {
  let paused = false;
  let imageData: { data: any } | null = null;
  let rafId: number | null = null;
  let destroyed = false;
  let preset = PRESETS[0];
  let cols = 0,
    rows = 0;
  let U: Float32Array<ArrayBuffer> | null = null,
    V: Float32Array<ArrayBuffer> | null = null,
    U2: Float32Array<ArrayBuffer> | null = null,
    V2: Float32Array<ArrayBuffer> | null = null;
  let mask: Uint8Array<ArrayBuffer> | null = null;

  function allocate() {
    cols = Math.max(2, Math.ceil(host.getWidth() / SIM_SCALE));
    rows = Math.max(2, Math.ceil(host.getHeight() / SIM_SCALE));
    // Resize the canvas's pixel buffer to the sim grid. CSS sizes the
    // canvas element to its container; the browser scales the pixel
    // buffer up, giving the watercolor look.
    host.canvas.width = cols;
    host.canvas.height = rows;
    // The DPR transform the host put on the context is meaningless here
    // because we're using the canvas backing buffer directly. Re-fetch
    // a fresh context and reset its transform.
    const ctx = host.canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    imageData = ctx.createImageData(cols, rows);
    const N = cols * rows;
    U = new Float32Array(N);
    V = new Float32Array(N);
    U2 = new Float32Array(N);
    V2 = new Float32Array(N);
    mask = new Uint8Array(N);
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
    const m = mask!;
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
    const uArr = U!,
      vArr = V!,
      u2Arr = U2!,
      v2Arr = V2!,
      m = mask!;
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
    const _U = U!,
      _V = V!,
      _U2 = U2!,
      _V2 = V2!,
      _mask = mask!;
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
        const u = _U[i],
          v = _V[i];
        const lapU =
          0.2 * (_U[yi + x - 1] + _U[yi + x + 1] + _U[yu + x] + _U[yd + x]) +
          0.05 * (_U[yu + x - 1] + _U[yu + x + 1] + _U[yd + x - 1] + _U[yd + x + 1]) -
          u;
        const lapV =
          0.2 * (_V[yi + x - 1] + _V[yi + x + 1] + _V[yu + x] + _V[yd + x]) +
          0.05 * (_V[yu + x - 1] + _V[yu + x + 1] + _V[yd + x - 1] + _V[yd + x + 1]) -
          v;
        const uvv = u * v * v;
        _U2[i] = u + (Du * lapU - uvv + F * (1 - u));
        _V2[i] = v + (Dv * lapV + uvv - (F + k) * v);
      }
    }
    let t;
    t = U;
    U = U2;
    U2 = t;
    t = V;
    V = V2;
    V2 = t;
  }

  function render() {
    const dark = host.isDark();
    const r = dark ? 150 : 95;
    const g = dark ? 200 : 145;
    const b = dark ? 255 : 220;
    const data = imageData!.data;
    const v = V!;
    const m = mask!;
    const N: number = v.length;
    const GAIN = 450;
    const ALPHA_CAP = 170;
    for (let i = 0; i < N; i++) {
      const off = i * 4;
      if (m[i]) {
        data[off + 3] = 0;
        continue;
      }
      let a = v[i] * GAIN;
      if (a > ALPHA_CAP) a = ALPHA_CAP;
      else if (a < 0) a = 0;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
    // Re-fetch context — the allocator nuked the previous transform but
    // a host.onResize could have called allocate() since.
    host.canvas.getContext("2d").putImageData(imageData, 0, 0);
  }

  function loop() {
    if (destroyed) return;
    updateMask();
    if (!paused) {
      for (let s = 0; s < STEPS_PER_FRAME; s++) step();
    }
    render();
    rafId = requestAnimationFrame(loop);
  }

  function cyclePreset(targetIdx: number) {
    preset = PRESETS[targetIdx];
    resetSim();
  }

  function seedAt(localX: number, localY: number) {
    if (!U || !V || !mask) return false;
    const uArr = U,
      vArr = V,
      m = mask;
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

  function pointerToLocal(e: { clientX: number; clientY: number }) {
    const r = host.canvas.getBoundingClientRect();
    // Map CSS pixels within the canvas's on-screen rect to sim-grid
    // coordinates (canvas backing buffer is cols × rows pixels).
    return {
      x: ((e.clientX - r.left) / r.width) * host.getWidth(),
      y: ((e.clientY - r.top) / r.height) * host.getHeight(),
    };
  }

  host.registerKeyHandler("turing", (e: { key: string | number }) => {
    if (e.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (isTextInput(e)) return false;
    if (e.key === " ") {
      paused = !paused;
      return true;
    }
    if (e.key === "r" || e.key === "R") {
      resetSim();
      return true;
    }
    if (e.key >= "1" && e.key <= "5") {
      const idx = +e.key - 1;
      if (idx < PRESETS.length) {
        cyclePreset(idx);
        return true;
      }
    }
    return false;
  });

  host.addPointerListener(
    "click",
    (e: {
      button: number;
      clientX: number;
      clientY: number;
      preventDefault: () => void;
      stopPropagation: () => void;
    }) => {
      if (e.button !== 0) return;
      const p = pointerToLocal(e);
      if (seedAt(p.x, p.y)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );

  host.onResize(() => {
    if (!destroyed) resetSim();
  });

  resetSim();
  rafId = requestAnimationFrame(loop);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      U = V = U2 = V2 = mask = imageData = null;
    },
  };
}
