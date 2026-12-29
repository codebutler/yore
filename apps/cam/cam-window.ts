// cam-window.ts — Cam's driver: the camera's lifecycle, the filter loop and
// snapshots. DOM-free and renderer-free (#1803): frames come from the camera
// service as pixels (sdk/system/camera.ts), each tick paints one picture
// with the Painter (filters.ts) for the output canvas, and a snapshot reads
// that picture back. The no-signal overlay is view.ts's; this file only ever
// reports a message.

import { write as vfsWrite, stat as vfsStat, folder } from "../../sdk/system/files.ts";
import { encodePixels } from "../../sdk/lib/images.ts";
import { openCamera, type Camera } from "../../sdk/system/camera.ts";
import type { Canvas } from "../../sdk/gui/toolkit.ts";
import type { Pixels } from "../../sdk/gui/drawing.ts";
import { canvasPicture, readCanvasPicture, recordPicture } from "../../sdk/gui/canvas-surface.ts";
import { DEFAULT_FILTER_ID, FILTERS, OUTPUT_HEIGHT, OUTPUT_WIDTH, paintNoBg } from "./filters.ts";

type CamFilter = (typeof FILTERS)[number];

const FRAME_INTERVAL_MS = 1000 / 18;

export interface CamCallbacks {
  onStatus: (msg: string) => void;
  onFilterLabel: (label: string) => void;
  /** Show/relabel the "NO SIGNAL"-style overlay; `null` hides it. */
  onOverlay: (msg: string | null) => void;
  /** Show or hide the button that turns the camera on. */
  onOffer: (on: boolean) => void;
}

export interface CamDriver {
  start(): Promise<void>;
  /** Offers to turn the camera on, unless it is on. */
  offer(): void;
  stop(): void;
  teardown(): void;
  snapshot(): Promise<void>;
  selectFilter(idx: number): void;
  toggleNoBg(): void;
  setDetail(v: number): void;
  filterIdx(): number;
  noBg(): boolean;
}

/** Drive the mounted output canvas (its backing fixed at the output size). */
export function createCamDriver(output: Canvas, cb: CamCallbacks): CamDriver {
  const state = {
    camera: null as Camera | null,
    /** Between a start and the next stop. */
    on: false,
    /** Bumped by every start and stop: a camera opened after a stop is closed. */
    generation: 0,
    detail: 96,
    fps: 0,
    lastFrameAt: 0,
    timerId: null as ReturnType<typeof setInterval> | null,
    /** A frame is being read and painted: the next tick waits for it. */
    busy: false,
    /** Something changed while a frame was painting: paint again after it. */
    again: false,
    filterIdx: Math.max(
      0,
      FILTERS.findIndex((f) => f.id === DEFAULT_FILTER_ID),
    ),
    noBg: false,
    frameSize: "",
  };

  function currentFilter(): CamFilter {
    const filter = FILTERS[state.filterIdx];
    if (filter === undefined)
      throw new RangeError(`Invalid camera filter index: ${String(state.filterIdx)}`);
    return filter;
  }
  function setStatus(msg: string): void {
    cb.onStatus(msg);
  }
  function applyFilterChrome(): void {
    const f = currentFilter();
    cb.onFilterLabel(f.label);
    output.imageRendering(f.pixelated ? "pixelated" : "auto");
  }
  function setNoSignal(msg: string): void {
    cb.onOverlay(msg);
    setStatus(msg);
  }

  // ── Camera lifecycle ──────────────────────────────────────────────────
  async function startStream(): Promise<void> {
    if (state.camera) return;
    const generation = ++state.generation;
    try {
      const camera = await openCamera({ idealWidth: 320, idealHeight: 240 });
      if (generation !== state.generation) {
        camera.close();
        return;
      }
      state.camera = camera;
      cb.onOverlay(null);
      syncSegmentation();
    } catch (err) {
      if (generation !== state.generation) return;
      const name = (err as { name?: string } | null)?.name;
      if (name === "MediaUnsupportedError") {
        setNoSignal("NO CAMERA API");
        return;
      }
      console.warn("[cam] opening the camera failed:", err);
      setNoSignal(
        name === "NotAllowedError"
          ? "PERMISSION DENIED"
          : name === "NotFoundError"
            ? "NO CAMERA FOUND"
            : "NO SIGNAL",
      );
    }
  }

  function stopStream(): void {
    state.generation++;
    state.camera?.close();
    state.camera = null;
    setStatus("CAMERA OFF");
  }

  // ── Render loop ───────────────────────────────────────────────────────
  function startLoop(): void {
    if (state.timerId) return;
    state.timerId = setInterval(() => void tick(), FRAME_INTERVAL_MS);
  }
  function stopLoop(): void {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  /** Reads the newest frame (and mask) and shows it filtered. False when
   *  there was no frame to show. */
  async function tick(): Promise<boolean> {
    const camera = state.camera;
    if (!camera) return false;
    if (state.busy) {
      state.again = true;
      return false;
    }
    state.busy = true;
    try {
      const frame = await camera.frame();
      const mask = state.noBg ? await camera.mask() : null;
      if (!frame || camera !== state.camera) return false;
      paint(frame, mask);
      return true;
    } catch (err) {
      console.warn("[cam] frame failed:", err);
      return false;
    } finally {
      state.busy = false;
      if (state.again) {
        state.again = false;
        void tick();
      }
    }
  }

  function paint(frame: Pixels, mask: Pixels | null): void {
    const filter = currentFilter();
    const picture = recordPicture(OUTPUT_WIDTH, OUTPUT_HEIGHT, (painter) => {
      const at = filter.paint(painter, frame, state.detail);
      if (mask) paintNoBg(painter, mask, at);
    });
    canvasPicture(output, picture);
    updateFps();
    state.frameSize = `${String(frame.width)}×${String(frame.height)}`;
    const tag = state.noBg
      ? mask
        ? "NO BG · "
        : state.camera?.canSegment
          ? "NO BG LOADING · "
          : "NO BG UNAVAILABLE · "
      : "";
    setStatus(`${tag}${state.frameSize} · ${String(state.fps)}fps`);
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
    void tick(); // immediate redraw
  }
  function toggleNoBg(): void {
    state.noBg = !state.noBg;
    syncSegmentation();
    void tick();
  }
  function syncSegmentation(): void {
    const camera = state.camera;
    if (!camera?.canSegment) return;
    camera.segment(state.noBg);
  }
  function setDetail(v: number): void {
    state.detail = v || 96;
  }

  // ── Snapshot ──────────────────────────────────────────────────────────
  async function snapshot(): Promise<void> {
    // A fresh frame first (the loop's is up to a tick old), then the
    // picture as the canvas shows it.
    while (state.busy) await new Promise((resolve) => setTimeout(resolve, 5));
    if (!(await tick())) {
      setStatus("NO SIGNAL — CAN’T SNAP");
      return;
    }
    const pixels = await readCanvasPicture(output);
    const stamp = timestampName();
    const filePath = await uniquePath(`${folder("desktop")}/Snap-${stamp}`);
    const blob = await encodePixels(
      {
        width: pixels.width,
        height: pixels.height,
        data: new Uint8ClampedArray(pixels.data.buffer, pixels.data.byteOffset, pixels.data.length),
      },
      { type: "image/jpeg", quality: 0.9 },
    );
    await vfsWrite(filePath, {
      type: "image",
      creator: "cam",
      blob,
      mime: "image/jpeg",
      size: blob.size,
    });
    setStatus(`SAVED ${pathBase(filePath)}`);
  }

  async function uniquePath(path: string): Promise<string> {
    const existing = await vfsStat(path).catch(() => null);
    if (!existing) return path;
    const dot = path.lastIndexOf(".");
    const base = dot > 0 ? path.slice(0, dot) : path;
    const ext = dot > 0 ? path.slice(dot) : "";
    for (let i = 2; i < 1000; i++) {
      const candidate = `${base}-${String(i)}${ext}`;
      const hit = await vfsStat(candidate).catch(() => null);
      if (!hit) return candidate;
    }
    return path;
  }

  applyFilterChrome();
  setStatus("CAMERA OFF");

  return {
    async start() {
      state.on = true;
      cb.onOffer(false);
      await startStream();
      startLoop();
    },
    offer() {
      if (!state.on) cb.onOffer(true);
    },
    stop() {
      state.on = false;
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
  return `${String(d.getFullYear())}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
