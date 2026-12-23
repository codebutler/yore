// What a WASM-4 console with a cartridge in it is, whichever engine runs it.
import type { Wasm4SavedState } from "../../../platform/vendors/wasm4-runtime.ts";
import { engineSlot, type Engine } from "../../internal/engine-slot.ts";

export interface Wasm4Boot {
  readonly bytes: Uint8Array;
  /** What its disk is kept as. */
  readonly diskName: string;
  readonly disk: Uint8Array | null;
  /** Says of every input that it came. */
  readonly debug: boolean;
}

export type Wasm4Heard =
  | { readonly type: "ready" }
  /** Its picture, RGBA, as long as it is being told. */
  | { readonly type: "frame"; readonly pixels: Uint8ClampedArray }
  | { readonly type: "error"; readonly message: string }
  /** The cartridge wrote its disk. */
  | { readonly type: "disk"; readonly bytes: Uint8Array }
  | { readonly type: "trace"; readonly message: string }
  | { readonly type: "notice"; readonly message: string };

/** A running cartridge. It plays its sound itself. */
export interface Wasm4Machine {
  input(gamepads: readonly number[], x: number, y: number, buttons: number): void;
  netplay(active: boolean, playerIndex: number): void;
  restart(): void;
  /** Keeps a state, for as long as it runs, and goes back to it. */
  saveState(): void;
  loadState(): void;
  exportState(): Promise<Wasm4SavedState>;
  importState(state: Wasm4SavedState): Promise<void>;
  exportDisk(): Promise<Uint8Array>;
  /** Puts another disk in and starts the cartridge again. */
  importDisk(bytes: Uint8Array): Promise<void>;
  /** Stops it; a disk that it wrote last is still told. */
  dispose(): Promise<void>;
}

export type Wasm4Engine = Engine<
  (boot: Wasm4Boot, hear: (heard: Wasm4Heard) => void) => Wasm4Machine
>;

export const wasm4Engine = engineSlot<Wasm4Engine["start"]>("WASM-4");
