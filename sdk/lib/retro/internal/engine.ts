// What a console session is, whichever engine runs it.
import type { Canvas } from "../../../gui/toolkit.ts";
import type { DialogParent } from "../../../system/dialog.ts";
import { engineSlot, type Engine } from "../../internal/engine-slot.ts";

/** A running console. */
export interface RetroSession {
  /** The core it runs on, as the user is told. */
  readonly core: string;
  pause(): void;
  resume(): void;
  reset(): void;
  saveState(slot: number): void;
  loadState(slot: number): void;
  /** Silences the console's sound (it keeps running). */
  setMuted(muted: boolean): void;
  /** Stops the console; resolves once its last saves are written. */
  dispose(): Promise<void>;
}

/** What a Retro launch needs besides its canvas. */
export interface RetroLaunch {
  /** The libretro core ("fceumm", "snes9x", …). */
  readonly core: string;
  readonly rom: Uint8Array;
  /** The ROM's file name; its battery save is named after it. */
  readonly fileName: string;
  /** The window it is in. */
  readonly parent?: DialogParent;
  readonly signal: AbortSignal;
  /** The console stopped by itself or failed after starting. */
  readonly onFailure: (message: string) => void;
}

export type RetroEngine = Engine<(canvas: Canvas, launch: RetroLaunch) => Promise<RetroSession>>;

export const retroEngine = engineSlot<RetroEngine["start"]>("Retro");
