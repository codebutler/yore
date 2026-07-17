// cam-window.ts — the DOM-owning driver for Cam. The toolkit view (view.ts)
// builds the toolbar / DETAIL slider / statusbar and hands this file the empty
// `.cam-view` host element (via Widget.hostEl); everything that genuinely needs
// DOM — the output <canvas>, the hidden source <video>, the no-signal overlay,
// getUserMedia, the render loop, the segmenter, snapshotting — lives here,
// operating on that host. Same seam as machines/screen-host + filer-window: a
// typed .ts driver reached from index.ts. DOM-typed: checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it from
// the no-DOM gate), zero `any` — the `.hostEl()` element arrives as `unknown`
// and is cast once at entry. The pure filter render math (filters.js) stays
// untouched; segmenter.ts is its own DOM-typed driver (registered
// independently in tsconfig.drivers.json).

import { write as vfsWrite, stat as vfsStat } from "../../vfs/index.ts";
import { FILTERS, applyNoBg } from "./filters.ts";
import * as seg from "./segmenter.ts";

// One entry of filters.js's FILTERS table (checkJs:false — typed at the seam).
type CamFilter = (typeof FILTERS)[number];

const SNAP_DIR = "/Home/Desktop";
const FRAME_INTERVAL_MS = 1000 / 18;
const DEFAULT_FILTER_ID = "ascii";

export interface CamCallbacks {
  onStatus: (msg: string) => void;
  onFilterLabel: (label: string) => void;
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

// Build the canvas / video / overlay inside `host` and return the webcam driver.
// `host` is the opaque `.cam-view` element handed over by the view.
export function createCamDriver(hostEl: unknown, cb: CamCallbacks): CamDriver {
  const host = hostEl as HTMLElement;
  host.style.position = "relative";
  host.style.overflow = "hidden";
  host.style.background = "#000";

  const canvas = document.createElement("canvas");
  // object-fit: contain output canvas, full-bleed. image-rendering flips per
  // filter (chunky filters want pixelated, PHOTO/CRT want smooth).
  canvas.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;image-rendering:auto;";
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

  const video = document.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  // Hidden but laid out so frame delivery doesn't pause — the data source for
  // every filter, never shown directly.
  video.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000;opacity:0;pointer-events:none;";

  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:absolute;inset:0;display:none;align-items:center;justify-content:center;" +
    "background:repeating-linear-gradient(0deg,#111 0 2px,#1a1a1a 2px 4px),#000;" +
    "color:#888;font:700 14px monospace;letter-spacing:0.15em;pointer-events:none;";
  const overlayMsg = document.createElement("div");
  overlayMsg.textContent = "NO SIGNAL";
  overlay.appendChild(overlayMsg);

  host.append(canvas, video, overlay);

  const samplerCanvas = document.createElement("canvas");
  const sampler = {
    canvas: samplerCanvas,
    ctx: samplerCanvas.getContext("2d", {
      willReadFrequently: true,
    }) as CanvasRenderingContext2D,
  };

  const state = {
    stream: null as MediaStream | null,
    detail: 96,
    fps: 0,
    lastFrameAt: 0,
    timerId: null as ReturnType<typeof setInterval> | null,
    filterIdx: Math.max(
      0,
      FILTERS.findIndex((f) => f.id === DEFAULT_FILTER_ID),
    ),
    noBg: false,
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
    canvas.style.imageRendering = f.pixelated ? "pixelated" : "auto";
  }
  function setNoSignal(msg: string): void {
    overlay.style.display = "flex";
    overlayMsg.textContent = msg;
    setStatus(msg);
  }
  function clearNoSignal(): void {
    overlay.style.display = "none";
  }

  // ── Stream lifecycle ──────────────────────────────────────────────────
  async function startStream(): Promise<void> {
    if (state.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setNoSignal("NO CAMERA API");
      return;
    }
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false,
      });
      video.srcObject = state.stream;
      await new Promise<void>((resolve) => {
        if (video.readyState >= 2) return resolve();
        video.addEventListener("loadeddata", () => resolve(), { once: true });
      });
      try {
        await video.play();
      } catch {
        /* overlay handles surfacing */
      }
      clearNoSignal();
      syncSegmenter();
    } catch (err) {
      console.warn("[cam] getUserMedia failed:", err);
      const name = (err as { name?: string } | null)?.name;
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
    if (state.stream) {
      for (const t of state.stream.getTracks()) t.stop();
      state.stream = null;
    }
    video.srcObject = null;
    seg.stop();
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
    if (!state.stream || !video.videoWidth) return;
    const filter = currentFilter();
    const out = { canvas, ctx };
    try {
      filter.render(out, sampler, video, state.detail);
    } catch (err) {
      console.warn("[cam] filter render failed:", filter.id, err);
    }
    if (state.noBg) {
      const mask = seg.getMask();
      if (mask) {
        try {
          applyNoBg(out, mask);
        } catch (err) {
          console.warn("[cam] no-bg composite failed:", err);
        }
      }
    }
    updateFps();
    const tag = state.noBg ? (seg.getMask() ? "NO BG · " : "NO BG LOADING · ") : "";
    setStatus(`${tag}${canvas.width}×${canvas.height} · ${state.fps}fps`);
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
    if (state.stream && video.videoWidth) tick(); // immediate redraw
  }
  function toggleNoBg(): void {
    state.noBg = !state.noBg;
    syncSegmenter();
    if (state.stream && video.videoWidth) tick();
  }
  function syncSegmenter(): void {
    if (state.noBg && state.stream) seg.start(video);
    else if (seg.isActive()) seg.stop();
  }
  function setDetail(v: number): void {
    state.detail = v || 96;
  }

  // ── Snapshot ──────────────────────────────────────────────────────────
  async function snapshot(): Promise<void> {
    if (!state.stream || !video.videoWidth) {
      setStatus("NO SIGNAL — CAN’T SNAP");
      return;
    }
    tick(); // grab the current frame (loop is ~55ms stale otherwise)
    const stamp = timestampName();
    const filePath = await uniquePath(`${SNAP_DIR}/Snap-${stamp}`);
    const body = canvas.toDataURL("image/jpeg", 0.9);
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
