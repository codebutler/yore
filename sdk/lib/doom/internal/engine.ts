// What a DOOM session is, whichever engine runs it.
import type { Canvas } from "../../../gui/toolkit.ts";
import { engineSlot, type Engine } from "../../internal/engine-slot.ts";
import type { WorkerSocket } from "../../worker-websocket.ts";
import type { WadFile } from "./wads.ts";

/** A running DOOM. */
export interface DoomSession {
  /** Stops the engine and releases what it had. */
  dispose(): Promise<void>;
}

/** What a DOOM launch needs besides its canvas. */
export interface DoomLaunch {
  /** Extra chocolate-doom arguments (`-server`, `-skill 2`, …). */
  readonly arguments?: readonly string[];
  /** IWADs and PWADs to use in place of the shareware IWAD. */
  readonly files?: readonly WadFile[];
  /** Opens the engine's WebSockets (netplay). Without it the engine has none. */
  readonly socket?: (url: string, protocols?: string | string[]) => WorkerSocket;
  /** Ends the session before it is disposed. */
  readonly signal: AbortSignal;
  /** The engine stopped by itself or failed after starting. */
  readonly onFailure: (message: string) => void;
}

export type DoomEngine = Engine<(canvas: Canvas, launch: DoomLaunch) => Promise<DoomSession>>;

export const doomEngine = engineSlot<DoomEngine["start"]>("DOOM");
