// A WASM-4 cartridge that runs. In a browser it is WebAssembly in a worker
// (wasm4/internal/web-session.ts); on the Linux desktop it runs on Wasmtime, in
// a process of its own (wasm4/internal/linux-session.ts). The application owns
// its catalog, disk name and VFS policy; the engine owns execution and sound,
// and all renderers draw the same pixels.
import {
  wasm4Engine,
  type Wasm4Boot,
  type Wasm4Heard,
  type Wasm4Machine,
} from "./wasm4/internal/engine.ts";

export type { Wasm4Boot, Wasm4Heard, Wasm4Machine } from "./wasm4/internal/engine.ts";
export {
  WASM4_HEIGHT,
  WASM4_WIDTH,
  type Wasm4SavedState,
} from "../platform/vendors/wasm4-runtime.ts";

export interface Wasm4ConsoleState {
  readonly phase: "idle" | "loading" | "playing" | "error";
  readonly message?: string;
}

/** The console, once it is loaded; it starts a cartridge at once. */
export async function loadWasm4(): Promise<
  (boot: Wasm4Boot, hear: (heard: Wasm4Heard) => void) => Wasm4Machine
> {
  return (await wasm4Engine.load()).start;
}
