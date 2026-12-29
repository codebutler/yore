// What a Flash session is, whichever build of Ruffle plays it.
import type { Canvas } from "../../../gui/toolkit.ts";
import { engineSlot, type Engine } from "../../internal/engine-slot.ts";

/** A playing movie. */
export interface FlashSession {
  play(): void;
  pause(): void;
  /** Starts the movie over. */
  rewind(): void;
  /** Stops the player; resolves once its saved data is written. */
  dispose(): Promise<void>;
}

/** What a Flash launch needs besides its canvas. */
export interface FlashLaunch {
  /** The movie: a `.swf` file's bytes. */
  readonly swf: Uint8Array;
  readonly name: string;
  readonly signal: AbortSignal;
  /** The player failed after the movie started. */
  readonly onFailure: (message: string) => void;
}

export type FlashEngine = Engine<(canvas: Canvas, launch: FlashLaunch) => Promise<FlashSession>>;

export const flashEngine = engineSlot<FlashEngine["start"]>("Flash");
