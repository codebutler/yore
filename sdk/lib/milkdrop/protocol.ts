// The MilkDrop session's worker protocol (sdk/lib/milkdrop.ts ↔
// internal/milkdrop-worker.ts) and the small arithmetic both sides share.
// Pure and headless. The canvas the boot message carries is attached by the
// canvas bridge and typed only inside the worker.
import type { PresetInfo } from "./preset-pack.ts";

/** The samples one frame of `dtSeconds` brings at `sampleRate`, no more than
 *  the analyser's window holds and never negative. */
export function freshSampleCount(
  dtSeconds: number,
  sampleRate: number,
  windowLength: number,
): number {
  const count = Math.round(sampleRate * dtSeconds);
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(count, windowLength);
}

/** The analyser window that `null` stands in for. */
const SILENT_WINDOW = 2048;

/** The samples `dtSeconds` brought of an analyser's mono 8-bit window (`null` is
 *  silence), in a copy: the analyser may use its buffer again. */
export function freshSamples(
  wave: Uint8Array | null,
  dtSeconds: number,
  sampleRate: number,
): Uint8Array<ArrayBuffer> {
  const count = freshSampleCount(dtSeconds, sampleRate, wave?.length ?? SILENT_WINDOW);
  return wave ? wave.slice(wave.length - count) : new Uint8Array(count).fill(128);
}

/** A surface size in device pixels: `css` times `scale`, rounded, at least 1. */
export function clampBacking(
  css: { readonly width: number; readonly height: number },
  scale: number,
): { width: number; height: number } {
  const side = (value: number) => {
    const pixels = Math.round(value * scale);
    return Number.isFinite(pixels) && pixels >= 1 ? pixels : 1;
  };
  return { width: side(css.width), height: side(css.height) };
}

/** Page → worker: start. The bridge adds the surface as `canvas`. */
export interface MilkdropBootMessage {
  readonly type: "boot";
  /** The engine's ES module (its wasm sits beside it). */
  readonly moduleUrl: string;
  /** The gzipped preset pack. */
  readonly packUrl: string;
  /** The surface's size in device pixels. */
  readonly width: number;
  readonly height: number;
  /** Draw on each `frame` (the display's pace), or on the worker's own clock. */
  readonly displayPaced: boolean;
  /** Post `log` lines. */
  readonly debug: boolean;
}

/** The page's messages to the worker. */
export type MilkdropInMessage =
  | MilkdropBootMessage
  /** New mono 8-bit samples (transferred). Display-paced, also the cue to draw. */
  | { readonly type: "frame"; readonly pcm: Uint8Array }
  | { readonly type: "load"; readonly index: number; readonly smooth: boolean }
  /** The surface's new size in device pixels. */
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  /** Nobody can see the canvas (true), or somebody can again: a self-paced
   *  worker stops and restarts its clock; a display-paced one draws only on
   *  `frame` anyway. */
  | { readonly type: "suspend"; readonly on: boolean }
  | { readonly type: "quit" };

/** The worker's messages to the page. */
export type MilkdropOutMessage =
  /** Loading moved on: bytes of the preset pack so far, of `total` when known. */
  | { readonly type: "progress"; readonly loaded: number; readonly total: number | null }
  | { readonly type: "ready"; readonly presets: readonly PresetInfo[] }
  /** A frame was drawn and published: commit the canvas. */
  | { readonly type: "frame" }
  | { readonly type: "preset-loaded"; readonly index: number }
  | { readonly type: "preset-failed"; readonly index: number; readonly reason: string }
  /** The engine cannot run (before `ready`) or stopped (after it). */
  | { readonly type: "fatal"; readonly text: string }
  | { readonly type: "log"; readonly text: string }
  /** `quit` was handled: the worker may be terminated. */
  | { readonly type: "quit-done" };
