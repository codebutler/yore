// cam-window.ts — Cam's webcam driver: getUserMedia lifecycle, the filter
// render loop, and snapshotting. DOM-free (#627 Phase 3 §4) — every DOM
// touch now lives behind the retained CameraSource and Canvas widgets;
// MediaPipe segmentation is sdk/platform/vendors/mediapipe.ts. This file only
// ever holds semantic drawable-frame/Canvas/MaskFrame capabilities. The
// no-signal overlay moved into view.ts (pure toolkit chrome — see
// `CamCallbacks.onOverlay`); this file only ever reports a message.

import { write as vfsWrite, stat as vfsStat } from "../../vfs/index.ts";
import { FILTERS, applyNoBg } from "./filters.ts";
import * as mediapipe from "../../../sdk/platform/vendors/mediapipe.ts";
import type { CameraSource, Canvas } from "../../../sdk/gui/toolkit.ts";

// One entry of filters.js's FILTERS table (checkJs:false — typed at the seam).
type CamFilter = (typeof FILTERS)[number];

const SNAP_DIR = "/Home/Desktop";
const FRAME_INTERVAL_MS = 1000 / 18;
const DEFAULT_FILTER_ID = "ascii";

export interface CamCallbacks {
  onStatus: (msg: string) => void;
  onFilterLabel: (label: string) => void;
  /** Show/relabel the "NO SIGNAL"-style overlay; `null` hides it. */
  onOverlay: (msg: string | null) => void;
}

export interface CamDriver {
  start(): Promise<void>;
  stop(): void;
  teardown(): void;
  snapshot(): Promise<void>;
  selectFilter(idx: number): void;
  toggleNoBg(): void;
  setDetail(v: number): void;
  filterIdx(): number;
  noBg(): boolean;
}

// Bind the already-mounted retained output/sampler canvases and camera source
// to the filter driver.
export function createCamDriver(
  outSurface: Canvas,
  samplerSurface: Canvas,
  camera: CameraSource,
  cb: CamCallbacks,
): CamDriver {
  const outCtx = outSurface.ctx();
  // object-fit: contain output canvas, full-bleed. image-rendering flips per
  // filter (chunky filters want pixelated, PHOTO/CRT want smooth).

  // Hidden but laid out so frame delivery doesn't pause — the data source
  // for every filter, never shown directly.
  const samplerCtx = samplerSurface.ctx();

  const out = { canvas: outCtx.canvas, ctx: outCtx };
  const sampler = { canvas: samplerCtx.canvas, ctx: samplerCtx };

  const state = {
    active: false,
    detail: 96,
    fps: 0,
    lastFrameAt: 0,
    timerId: null as ReturnType<typeof setInterval> | null,
    filterIdx: Math.max(
      0,
      FILTERS.findIndex((f) => f.id === DEFAULT_FILTER_ID),
    ),
    noBg: false,
    frame: null as ReturnType<CameraSource["frame"]> | null,
  };

  function currentFilter(): CamFilter {
    return FILTERS[state.filterIdx];
  }
  function setStatus(msg: string): void {
    cb.onStatus(msg);
  }
  function applyFilterChrome(): void {
    const f = currentFilter();
    cb.onFilterLabel(f.label);
    outSurface.imageRendering(f.pixelated ? "pixelated" : "auto");
  }
  function setNoSignal(msg: string): void {
    cb.onOverlay(msg);
    setStatus(msg);
  }
  function clearNoSignal(): void {
    cb.onOverlay(null);
  }

  // ── Stream lifecycle ──────────────────────────────────────────────────
  async function startStream(): Promise<void> {
    if (state.active) return;
    try {
      await camera.start({ idealWidth: 320, idealHeight: 240 });
      state.frame = camera.frame();
      state.active = true;
      clearNoSignal();
      syncSegmenter();
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      if (name === "MediaUnsupportedError") {
        setNoSignal("NO CAMERA API");
        return;
      }
      console.warn("[cam] getUserMedia failed:", err);
      const reason =
        name === "NotAllowedError"
          ? "PERMISSION DENIED"
          : name === "NotFoundError"
            ? "NO CAMERA FOUND"
            : "NO SIGNAL";
      setNoSignal(reason);
    }
  }

  function stopStream(): void {
    camera.stop();
    state.frame = null;
    state.active = false;
    mediapipe.stop();
    setStatus("CAMERA OFF");
  }

  // ── Render loop ───────────────────────────────────────────────────────
  function startLoop(): void {
    if (state.timerId) return;
    state.timerId = setInterval(tick, FRAME_INTERVAL_MS);
  }
  function stopLoop(): void {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function tick(): void {
    const frame = state.frame;
    if (!state.active || !frame?.width) return;
    const filter = currentFilter();
    try {
      filter.render(out, sampler, frame, state.detail);
    } catch (err) {
      console.warn("[cam] filter render failed:", filter.id, err);
    }
    if (state.noBg) {
      const mask = mediapipe.getMask();
      if (mask) {
        try {
          applyNoBg(out, mask);
        } catch (err) {
          console.warn("[cam] no-bg composite failed:", err);
        }
      }
    }
    updateFps();
    const tag = state.noBg ? (mediapipe.getMask() ? "NO BG · " : "NO BG LOADING · ") : "";
    setStatus(`${tag}${out.canvas.width}×${out.canvas.height} · ${state.fps}fps`);
  }

  function updateFps(): void {
    const now = performance.now();
    if (state.lastFrameAt) {
      const dt = now - state.lastFrameAt;
      if (dt > 0) {
        const inst = 1000 / dt;
        state.fps = Math.round(state.fps ? state.fps * 0.8 + inst * 0.2 : inst);
      }
    }
    state.lastFrameAt = now;
  }

  // ── Controls ──────────────────────────────────────────────────────────
  function selectFilter(idx: number): void {
    state.filterIdx = idx;
    applyFilterChrome();
    if (state.active && state.frame?.width) tick(); // immediate redraw
  }
  function toggleNoBg(): void {
    state.noBg = !state.noBg;
    syncSegmenter();
    if (state.active && state.frame?.width) tick();
  }
  function syncSegmenter(): void {
    if (state.noBg && state.active && state.frame) mediapipe.start(state.frame);
    else if (mediapipe.isActive()) mediapipe.stop();
  }
  function setDetail(v: number): void {
    state.detail = v || 96;
  }

  // ── Snapshot ──────────────────────────────────────────────────────────
  async function snapshot(): Promise<void> {
    if (!state.active || !state.frame?.width) {
      setStatus("NO SIGNAL — CAN’T SNAP");
      return;
    }
    tick(); // grab the current frame (loop is ~55ms stale otherwise)
    const stamp = timestampName();
    const filePath = await uniquePath(`${SNAP_DIR}/Snap-${stamp}`);
    const blob = await outCtx.canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    const body = await blobToDataUrl(blob);
    await vfsWrite(filePath, { type: "image", creator: "paint", body });
    setStatus(`SAVED ${pathBase(filePath)}`);
  }

  async function uniquePath(path: string): Promise<string> {
    const existing = await vfsStat(path).catch(() => null);
    if (!existing) return path;
    const dot = path.lastIndexOf(".");
    const base = dot > 0 ? path.slice(0, dot) : path;
    const ext = dot > 0 ? path.slice(dot) : "";
    for (let i = 2; i < 1000; i++) {
      const candidate = `${base}-${i}${ext}`;
      const hit = await vfsStat(candidate).catch(() => null);
      if (!hit) return candidate;
    }
    return path;
  }

  applyFilterChrome();
  setStatus("CAMERA OFF");

  return {
    async start() {
      await startStream();
      startLoop();
    },
    stop() {
      stopLoop();
      stopStream();
    },
    teardown() {
      stopLoop();
      stopStream();
    },
    snapshot,
    selectFilter,
    toggleNoBg,
    setDetail,
    filterIdx: () => state.filterIdx,
    noBg: () => state.noBg,
  };
}

function pathBase(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
function timestampName(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("failed to read blob"));
    reader.readAsDataURL(blob);
  });
}
