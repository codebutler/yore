// sdk/platform/media-host.ts — the camera/video-element capability
// (#627 Phase 3 §4 — cam's webcam pipeline + flick's <video> playback
// backend). Both consumers ultimately just need a live <video> element fed
// by either getUserMedia or a VFS blob URL; this module owns that element
// end-to-end (creation, attachment, styling, lifecycle) so neither program
// file ever names an `HTMLVideoElement`/`MediaStream`/`MediaStreamConstraints`
// — DOM types unique to camera/video work that the shared `El` node handle
// deliberately doesn't carry (same rationale as canvas.ts owning
// `HTMLCanvasElement`/`OffscreenCanvas`).
//
// THE TYPING TRICK (precedent: canvas.ts's `CanvasEl.ctx()`). `MediaHost.video`
// hands back the REAL <video> element, narrowed to the `MediaSurface`
// structural shape (`videoWidth`/`videoHeight` — the two reads cam's filter
// pipeline needs every frame). Because the runtime value genuinely IS the
// element, a DOM-free caller can pass it straight into a 2D context's
// `drawImage()` (filters.ts's `image: unknown` parameter) with zero platform
// round-trip per frame — cam's six filters keep their existing per-filter
// sampling/mirroring math untouched.
//
// DEVIATIONS from the design spec's §4 sketch (docs/superpowers/specs/
// 2026-07-22-627-phase3-capability-hosts.md), each load-bearing:
//   - `load(url)`/`play()`/`pause()`/`seek()` are four separate methods
//     rather than the spec's single `play(url)` — flick's shared
//     `PlaybackBackend` contract (backend-types.ts) already requires
//     `load()`/`play()` as distinct calls (view.ts awaits `load()` then
//     independently awaits `play()`), so merging them would break that
//     contract for zero benefit.
//   - `onLoaded`/`onPlayingChange` are added alongside the spec's `onTime` —
//     flick's transport UI needs the loadedmetadata moment (to prime the
//     seek bar's max) and the boolean playing state (to swap the transport's
//     play/pause icon) as distinct signals; `onTime` alone conflates them.
//   - `startCamera` takes a small DOM-free `CameraConstraints` record instead
//     of a raw `MediaStreamConstraints` (a DOM type program code — and even
//     this file's own public signature — must not name).

import { createEl, wrapUnknown, type El, type Dispose } from "./dom.ts";
import type { CanvasSurface } from "./canvas.ts";

/** The platform-owned <video> element, narrowed to the two live reads a
 *  frame-sampling caller needs. The underlying value IS the real element
 *  (see the module header) — never destructure/store it beyond these two
 *  fields; every other capability goes through `MediaHost`. */
export interface MediaSurface {
  readonly videoWidth: number;
  readonly videoHeight: number;
}

/** DOM-free camera-request shape — the two knobs cam's original
 *  `getUserMedia({ video: { width: { ideal }, height: { ideal } }, audio })`
 *  call used. Audio defaults to false (neither consumer wants a mic). */
export interface CameraConstraints {
  readonly idealWidth?: number;
  readonly idealHeight?: number;
  readonly audio?: boolean;
}

export interface MediaHostOpts {
  /** Opaque host element the <video> mounts into (a `.hostEl()` handout). */
  attach: unknown;
  className?: string;
  /** false = fully transparent + non-interactive: cam's hidden frame source,
   *  drawn FROM but never shown directly. Default true (flick's visible
   *  player). */
  visible?: boolean;
  /** "absolute-fill" (default): `position:absolute;inset:0` overlay — cam's
   *  canvas/video stack inside a `position:relative` host. "block": normal
   *  flow, `max-width/max-height: 100%` letterboxing — flick's player inside
   *  a flex-centered stage (must NOT be absolutely positioned there). */
  layout?: "absolute-fill" | "block";
  objectFit?: "contain" | "cover";
  autoplay?: boolean;
  muted?: boolean;
  /** Also mirror `playsInline` onto the `playsinline` content attribute —
   *  cam's belt-and-suspenders for older Safari (see the pre-port
   *  cam-window.ts). Default false; the IDL property is always set. */
  playsInlineAttr?: boolean;
  preload?: "none" | "metadata" | "auto";
}

/** Thrown by `startCamera()` when the platform has no camera API at all
 *  (`navigator.mediaDevices.getUserMedia` missing) — distinct from a
 *  `getUserMedia` rejection (`NotAllowedError`/`NotFoundError`/…) so a
 *  caller can tell "no camera support" from "camera present but denied". */
export class MediaUnsupportedError extends Error {
  constructor() {
    super("camera API unavailable");
    this.name = "MediaUnsupportedError";
  }
}

export interface MediaHost {
  readonly video: MediaSurface;

  // ── camera (cam) ──
  /** Acquire a camera stream and wait for the first frame (mirrors the
   *  original getUserMedia → srcObject → loadeddata-or-readyState≥2 →
   *  best-effort play() sequence). No-ops if a stream is already active.
   *  Rejects with `MediaUnsupportedError` when the API is missing, or the
   *  raw `getUserMedia` rejection otherwise (caller reads `.name` to map
   *  NotAllowedError/NotFoundError to a status message). */
  startCamera(constraints?: CameraConstraints): Promise<void>;
  /** Stop every track and clear the source — idempotent. */
  stop(): void;
  /** Draw the CURRENT video frame into `surface`, full-bleed — the raw
   *  `drawImage(video, 0, 0)` a simple preview needs, kept inside platform
   *  so the video element never crosses the boundary. */
  frameTo(surface: CanvasSurface): void;
  /** Grab the current video frame as an encoded image Blob (jpeg by default)
   *  — `OffscreenCanvas.convertToBlob` staged through an internal scratch
   *  canvas, since `toDataURL` is unavailable on a canvas whose control has
   *  been transferred offscreen (see canvas.ts's module header). */
  snapshot(type?: string, quality?: number): Promise<Blob>;

  // ── playback (flick) ──
  load(url: string): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  /** Seek to an absolute time, in seconds (clamped to >= 0). */
  seek(seconds: number): void;
  isPlaying(): boolean;
  currentTime(): number;
  duration(): number;
  /** Fires on `loadedmetadata` — duration/dimensions just became known. */
  onLoaded(fn: () => void): Dispose;
  /** Fires on `timeupdate` with the current position + duration, seconds. */
  onTime(fn: (t: number, dur: number) => void): Dispose;
  /** Fires on `play`/`pause`/`ended` with the resulting playing state. */
  onPlayingChange(fn: (playing: boolean) => void): Dispose;

  /** Stop any camera stream, pause playback, clear the source, and remove
   *  the element — best-effort (mirrors video-backend.ts's classic
   *  try/catch dispose). */
  teardown(): void;
}

// Narrowing an `instanceof` guard doesn't persist into the sibling function
// DECLARATIONS below (each is its own control-flow scope) — so `raw` gets
// its `HTMLVideoElement` type from THIS function's return annotation
// instead, not from a guard `createMediaHost` would otherwise repeat.
function createVideoHandle(): { handle: El; raw: HTMLVideoElement } {
  const handle = createEl("video");
  const raw = handle.raw;
  if (!(raw instanceof HTMLVideoElement)) {
    throw new Error("media-host: expected a <video> element");
  }
  return { handle, raw };
}

export function createMediaHost(opts: MediaHostOpts): MediaHost {
  const host = wrapUnknown(opts.attach);
  const { handle, raw } = createVideoHandle();
  if (opts.className) raw.className = opts.className;
  const objectFit = opts.objectFit ?? "contain";
  const layoutCss =
    opts.layout === "block"
      ? `display:block;max-width:100%;max-height:100%;width:100%;height:100%;object-fit:${objectFit};background:#000;`
      : `position:absolute;inset:0;width:100%;height:100%;object-fit:${objectFit};background:#000;`;
  raw.style.cssText = layoutCss + (opts.visible === false ? "opacity:0;pointer-events:none;" : "");
  raw.autoplay = !!opts.autoplay;
  raw.muted = !!opts.muted;
  raw.playsInline = true;
  if (opts.playsInlineAttr) raw.setAttribute("playsinline", "");
  if (opts.preload) raw.preload = opts.preload;
  host.append(handle);

  let stream: MediaStream | null = null;
  let scratch: OffscreenCanvas | null = null;

  function ensureScratch(): OffscreenCanvas {
    if (!scratch) scratch = new OffscreenCanvas(1, 1);
    return scratch;
  }

  async function startCamera(constraints?: CameraConstraints): Promise<void> {
    if (stream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new MediaUnsupportedError();
    }
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: constraints?.idealWidth ?? 320 },
        height: { ideal: constraints?.idealHeight ?? 240 },
      },
      audio: !!constraints?.audio,
    });
    raw.srcObject = stream;
    await new Promise<void>((resolve) => {
      if (raw.readyState >= 2) return resolve();
      raw.addEventListener("loadeddata", () => resolve(), { once: true });
    });
    try {
      await raw.play();
    } catch {
      /* caller's overlay handles surfacing */
    }
  }

  function stop(): void {
    if (stream) {
      for (const t of stream.getTracks()) t.stop();
      stream = null;
    }
    raw.srcObject = null;
  }

  function frameTo(surface: CanvasSurface): void {
    surface.ctx().drawImage(raw, 0, 0);
  }

  async function snapshot(type = "image/jpeg", quality = 0.9): Promise<Blob> {
    const off = ensureScratch();
    off.width = raw.videoWidth;
    off.height = raw.videoHeight;
    const ctx = off.getContext("2d");
    if (!ctx) throw new Error("media-host: 2d context unavailable");
    ctx.drawImage(raw, 0, 0);
    return off.convertToBlob({ type, quality });
  }

  async function load(url: string): Promise<void> {
    raw.src = url;
  }
  async function play(): Promise<void> {
    await raw.play();
  }
  function pause(): void {
    raw.pause();
  }
  function seek(seconds: number): void {
    raw.currentTime = Math.max(0, seconds);
  }
  function isPlaying(): boolean {
    return !raw.paused && !raw.ended;
  }
  function currentTime(): number {
    return raw.currentTime || 0;
  }
  function duration(): number {
    return raw.duration || 0;
  }
  function onLoaded(fn: () => void): Dispose {
    const listener = () => fn();
    raw.addEventListener("loadedmetadata", listener);
    return () => raw.removeEventListener("loadedmetadata", listener);
  }
  function onTime(fn: (t: number, dur: number) => void): Dispose {
    const listener = () => fn(currentTime(), duration());
    raw.addEventListener("timeupdate", listener);
    return () => raw.removeEventListener("timeupdate", listener);
  }
  function onPlayingChange(fn: (playing: boolean) => void): Dispose {
    const onPlay = () => fn(true);
    const onPause = () => fn(false);
    const onEnded = () => fn(false);
    raw.addEventListener("play", onPlay);
    raw.addEventListener("pause", onPause);
    raw.addEventListener("ended", onEnded);
    return () => {
      raw.removeEventListener("play", onPlay);
      raw.removeEventListener("pause", onPause);
      raw.removeEventListener("ended", onEnded);
    };
  }

  function teardown(): void {
    stop();
    try {
      raw.pause();
      raw.src = "";
      raw.remove();
    } catch {
      /* best-effort */
    }
  }

  return {
    video: raw,
    startCamera,
    stop,
    frameTo,
    snapshot,
    load,
    play,
    pause,
    seek,
    isPlaying,
    currentTime,
    duration,
    onLoaded,
    onTime,
    onPlayingChange,
    teardown,
  };
}
