// Cam filters. Each filter is a render function that draws a single
// frame of the live <video> into the output canvas. The shared sampler
// canvas exists so filters that need to downsample (everything except
// PHOTO and CRT) can read pixel data without setting up scratch state
// per frame.
//
// Signature: render(out, sampler, video, detail) → void
//   out      { canvas, ctx }   — the canvas that ends up on screen
//   sampler  { canvas, ctx }   — scratch canvas owned by the caller;
//                                resize freely
//   video    HTMLVideoElement  — already loaded, mirrored convention
//   detail   number            — coarse "resolution" knob from the
//                                toolbar slider; per-filter meaning
//
// All filters mirror horizontally (selfie convention).
//
// This module is imported both by cam/index.ts (no-DOM gate — tsconfig.nodom.json,
// lib omits "dom") and by the DOM-typed driver cam-window.ts (tsconfig.drivers.json,
// real HTMLCanvasElement/CanvasRenderingContext2D/HTMLVideoElement), so its own
// param types must not name a real DOM type — CamCanvas/CamCtx/CamVideoLike below
// describe only the members these functions actually touch. The real DOM objects
// the driver passes in satisfy them structurally (a wider object matches a
// narrower structural interface for free); `CamImageSource` stays `unknown` since
// drawImage's argument is opaque here (video/mask), same posture as amp-window.ts's
// `MidiData = unknown` seam.

const ASCII_RAMP = " .,:;i1tfLCG08@";

interface CamCanvas {
  width: number;
  height: number;
}
type CamImageSource = unknown;
interface CamCtx {
  // The real CanvasRenderingContext2D's fillStyle also accepts a
  // CanvasGradient/CanvasPattern (unavailable under this file's no-DOM lib),
  // so its declared type isn't assignable to a plain `string` field —
  // `unknown` since filters.ts only ever WRITES a string here, never reads.
  fillStyle: unknown;
  font: string;
  textBaseline: string;
  globalCompositeOperation: string;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  drawImage(image: CamImageSource, ...rest: number[]): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  putImageData(imageData: { data: Uint8ClampedArray }, x: number, y: number): void;
}
interface CamSurface {
  canvas: CamCanvas;
  ctx: CamCtx;
}
interface CamVideoLike {
  videoWidth: number;
  videoHeight: number;
}

function ensureSize(canvas: CamCanvas, w: number, h: number): void {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
}

function sampleVideo(
  sampler: CamSurface,
  video: CamVideoLike,
  cols: number,
  rows: number,
): Uint8ClampedArray {
  ensureSize(sampler.canvas, cols, rows);
  const ctx = sampler.ctx;
  ctx.save();
  ctx.translate(cols, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, cols, rows);
  ctx.restore();
  return ctx.getImageData(0, 0, cols, rows).data;
}

// ── PHOTO — native frame, mirrored. The "no filter" option. ─────────
function renderPhoto(out: CamSurface, _sampler: CamSurface, video: CamVideoLike): void {
  const vw = video.videoWidth,
    vh = video.videoHeight;
  ensureSize(out.canvas, vw, vh);
  const ctx = out.ctx;
  ctx.save();
  ctx.translate(vw, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0);
  ctx.restore();
}

// ── ASCII — green-on-black phosphor text. ──────────────────────────
function renderAscii(
  out: CamSurface,
  sampler: CamSurface,
  video: CamVideoLike,
  detail: number,
): void {
  const cols = clamp(detail, 30, 220);
  const rows = Math.floor((video.videoHeight / video.videoWidth) * cols * 0.5);
  const data = sampleVideo(sampler, video, cols, rows);

  const fontPx = 14;
  const cellW = fontPx * 0.6;
  const cellH = fontPx * 0.85;
  ensureSize(out.canvas, Math.ceil(cols * cellW), Math.ceil(rows * cellH));

  const ctx = out.ctx;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, out.canvas.width, out.canvas.height);
  ctx.fillStyle = "#b6ffb6";
  ctx.font = `${fontPx}px monospace`;
  ctx.textBaseline = "top";

  const last = ASCII_RAMP.length - 1;
  let p = 0;
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < cols; x++, p += 4) {
      const l = data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722;
      // Brighter source → sparser glyph (inverted ramp).
      const idx = last - Math.min(last, ((l / 255) * last) | 0);
      line += ASCII_RAMP[idx];
    }
    ctx.fillText(line, 0, y * cellH);
  }
}

// ── BLOCKS — color pixelate via fillRect tiles. ────────────────────
function renderBlocks(
  out: CamSurface,
  sampler: CamSurface,
  video: CamVideoLike,
  detail: number,
): void {
  const cols = clamp(Math.round(detail * 0.6), 24, 160);
  const rows = Math.floor((video.videoHeight / video.videoWidth) * cols);
  const data = sampleVideo(sampler, video, cols, rows);

  const cell = 8;
  ensureSize(out.canvas, cols * cell, rows * cell);

  const ctx = out.ctx;
  let p = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++, p += 4) {
      ctx.fillStyle = `rgb(${data[p]},${data[p + 1]},${data[p + 2]})`;
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
}

// ── DITHER — 4×4 Bayer ordered dither, 1-bit B&W. Mac Plus vibe. ───
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16); // 0..1

function renderDither(
  out: CamSurface,
  sampler: CamSurface,
  video: CamVideoLike,
  detail: number,
): void {
  const cols = clamp(detail * 2, 120, 480);
  const rows = Math.floor((video.videoHeight / video.videoWidth) * cols);
  const data = sampleVideo(sampler, video, cols, rows);

  ensureSize(out.canvas, cols, rows);
  const img = out.ctx.createImageData(cols, rows);
  const dst = img.data;
  let p = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++, p += 4) {
      const l = (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) / 255;
      const t = BAYER4[(y & 3) * 4 + (x & 3)];
      const v = l > t ? 255 : 0;
      dst[p] = dst[p + 1] = dst[p + 2] = v;
      dst[p + 3] = 255;
    }
  }
  out.ctx.putImageData(img, 0, 0);
}

// ── GAMEBOY — 4-shade green palette at ~Game Boy resolution. ──────
const GB_PALETTE = [
  [0x0f, 0x38, 0x0f], // darkest
  [0x30, 0x62, 0x30],
  [0x8b, 0xac, 0x0f],
  [0x9b, 0xbc, 0x0f], // lightest
];

function renderGameboy(
  out: CamSurface,
  sampler: CamSurface,
  video: CamVideoLike,
  detail: number,
): void {
  // Detail nudges the GB resolution up/down. Native GB is 160x144.
  const cols = clamp(Math.round(detail * 1.6), 100, 240);
  const rows = Math.floor((video.videoHeight / video.videoWidth) * cols);
  const data = sampleVideo(sampler, video, cols, rows);

  ensureSize(out.canvas, cols, rows);
  const img = out.ctx.createImageData(cols, rows);
  const dst = img.data;
  let p = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++, p += 4) {
      const l = data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722;
      const bucket = Math.min(3, (l / 64) | 0);
      // Invert so bright source maps to lightest green — matches how a
      // backlit GB feels.
      const [r, g, b] = GB_PALETTE[bucket];
      dst[p] = r;
      dst[p + 1] = g;
      dst[p + 2] = b;
      dst[p + 3] = 255;
    }
  }
  out.ctx.putImageData(img, 0, 0);
}

// ── CRT — video at near-native res, scanlines + slight green push. ─
function renderCRT(
  out: CamSurface,
  sampler: CamSurface,
  video: CamVideoLike,
  _detail: number,
): void {
  const vw = video.videoWidth,
    vh = video.videoHeight;
  ensureSize(out.canvas, vw, vh);
  const ctx = out.ctx;
  ctx.save();
  ctx.translate(vw, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0);
  ctx.restore();
  // Scanlines: dim every other row.
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  for (let y = 0; y < vh; y += 2) ctx.fillRect(0, y, vw, 1);
  // Slight green push via screen-blend tint.
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = "rgba(10,40,10,1)";
  ctx.fillRect(0, 0, vw, vh);
  ctx.globalCompositeOperation = "source-over";
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v | 0));
}

export const FILTERS = [
  { id: "photo", label: "PHOTO", pixelated: false, render: renderPhoto },
  { id: "ascii", label: "ASCII", pixelated: true, render: renderAscii },
  { id: "blocks", label: "BLOCKS", pixelated: true, render: renderBlocks },
  { id: "dither", label: "DITHER", pixelated: true, render: renderDither },
  { id: "gameboy", label: "GAMEBOY", pixelated: true, render: renderGameboy },
  { id: "crt", label: "CRT", pixelated: false, render: renderCRT },
];

// Post-step composited on top of whatever the active filter rendered:
// clip to the segmentation mask, drop chroma green underneath. The mask
// comes from the unmirrored video, so we mirror it here to align with
// the filter outputs (which all bake in the selfie horizontal flip).
export function applyNoBg(out: CamSurface, mask: CamImageSource): void {
  const w = out.canvas.width,
    h = out.canvas.height;
  const ctx = out.ctx;
  ctx.save();
  ctx.globalCompositeOperation = "destination-in";
  ctx.translate(w, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(mask, 0, 0, w, h);
  ctx.restore();
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#00b140"; // broadcast chroma green
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = "source-over";
}

export function filterById(id: string) {
  return FILTERS.find((f) => f.id === id) || FILTERS[0];
}
