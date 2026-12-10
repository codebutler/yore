// Public host services for a WASM-4 cartridge. The application owns its
// catalog, disk name and VFS policy; the private platform owns execution and
// audio. All renderers consume the same Canvas pixels from this worker.
import { workerHost } from "../platform/worker-host.ts";
import { createPcmStream } from "../platform/audio.ts";
import {
  WASM4_HEIGHT,
  WASM4_WIDTH,
  type Wasm4SavedState,
} from "../platform/vendors/wasm4-runtime.ts";
export { WASM4_HEIGHT, WASM4_WIDTH, type Wasm4SavedState };

export interface Wasm4ConsoleState {
  readonly phase: "idle" | "loading" | "playing" | "error";
  readonly message?: string;
}

export interface Wasm4Worker {
  readonly worker: Worker;
  dispose(): Promise<void>;
}

export function createWasm4Worker(): Wasm4Worker {
  return workerHost().createModuleWorker(new URL("./wasm4-worker.ts", import.meta.url));
}

/** An independent stream: closing the cartridge releases its pending sound. */
export function createWasm4Audio(): {
  play(sampleRate: number, channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]): void;
  close(): void;
} {
  return createPcmStream();
}
