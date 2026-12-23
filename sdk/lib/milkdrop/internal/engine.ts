// What a MilkDrop session is, whichever build of projectM draws it.
import type { Canvas } from "../../../gui/toolkit.ts";
import { engineSlot, type Engine } from "../../internal/engine-slot.ts";

/** One preset of the pack. */
export interface MilkdropPreset {
  readonly name: string;
  readonly folder: string;
}

/** MilkDrop cannot run here: the graphics are too old, or the engine or its presets failed
 *  to start. The message says why, in words a person can read. */
export class MilkdropUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MilkdropUnavailableError";
  }
}

/** A running MilkDrop visualizer. */
export interface MilkdropSession {
  /** Every preset in the pack, in pack order (`load` takes an index into it). */
  readonly presets: readonly MilkdropPreset[];
  /** Switches to preset `index`, blending (`"soft"`) or cutting (`"hard"`). */
  load(index: number, transition: "soft" | "hard"): void;
  /** Hands over this frame's audio (an analyser's mono 8-bit window; `null`
   *  is silence) and the time since the last frame. */
  pushAudio(wave: Uint8Array | null, dtSeconds: number): void;
  /** The canvas's new size in CSS pixels. */
  resize(cssWidth: number, cssHeight: number): void;
  /** Nobody can see the canvas (true: its window is minimized, hidden or on
   *  another desktop), or somebody can again (false). Suspended, the session
   *  drops the audio it is handed. A canvas the platform presents (not
   *  display-paced) keeps its own clock in the worker, which only this
   *  stops. A display-paced canvas parks by itself when its frame callbacks
   *  stop, and still draws on any callback that does come (a preview of the
   *  window), so for it this changes nothing else. Call it from the window's
   *  `onSuspendedChange` either way. */
  suspend(on: boolean): void;
  /** A preset is showing (also again after the GPU context came back). */
  onPresetLoaded(fn: (index: number) => void): void;
  /** A preset was rejected; the previous one keeps running. */
  onPresetFailed(fn: (index: number, reason: string) => void): void;
  /** The engine stopped after it started; the session is over. */
  onError(fn: (error: Error) => void): void;
  /** Ends the engine and what it had of the GPU. */
  dispose(): Promise<void>;
}

/** How far a session's first load has got: bytes of its presets download
 *  so far, of `total` when the server said (null otherwise). */
export interface MilkdropProgress {
  readonly loaded: number;
  readonly total: number | null;
}

/** What starting a session needs besides its canvas. */
export interface MilkdropOptions {
  /** Ends the session (before or after it started). */
  readonly signal: AbortSignal;
  /** Trace the engine's pipeline to the console as `[milkdrop]` lines. */
  readonly debug?: boolean;
  /** Hears the load move on, until the session starts. The first load
   *  fetches the engine and about 14 MB of presets. */
  readonly onProgress?: (progress: MilkdropProgress) => void;
  /** How long loading may go without any progress before starting fails
   *  (default 30 seconds). A slow link that keeps moving never fails. */
  readonly stallTimeoutMs?: number;
}

export type MilkdropEngine = Engine<
  (canvas: Canvas, options: MilkdropOptions) => Promise<MilkdropSession>
>;

export const milkdropEngine = engineSlot<MilkdropEngine["start"]>("MilkDrop");

/** What a session that `signal` ended rejects with. */
export function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (signal.aborted && reason instanceof Error && reason.name === "AbortError") return reason;
  return new DOMException("The MilkDrop session was closed", "AbortError");
}
