// A WASM-4 cartridge as the browser runs WebAssembly, in a worker of its own.
import { createPcmStream } from "../../../platform/audio.ts";
import type { Wasm4SavedState } from "../../../platform/vendors/wasm4-runtime.ts";
import { workerHost } from "../../../platform/worker-host.ts";
import type { Wasm4Boot, Wasm4Engine, Wasm4Heard, Wasm4Machine } from "./engine.ts";

/** How long a worker has to say that it has stopped, ms. */
const PATIENCE = 1_000;

interface Answered<Type extends string> {
  readonly type: Type;
  readonly id: number;
  readonly bytes?: Uint8Array;
  readonly state?: Wasm4SavedState;
  readonly error?: string;
}

type WorkerMessage =
  | Exclude<Wasm4Heard, { readonly type: "disk" }>
  | { readonly type: "disk"; readonly bytes: Uint8Array }
  | { readonly type: "stopped" }
  | {
      readonly type: "audio";
      readonly sampleRate: number;
      readonly channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
    }
  | Answered<"disk-result">
  | Answered<"state-result">;

interface Answer {
  readonly bytes?: Uint8Array;
  readonly state?: Wasm4SavedState;
}

function start(boot: Wasm4Boot, hear: (heard: Wasm4Heard) => void): Wasm4Machine {
  const owned = workerHost().createModuleWorker(new URL("../../wasm4-worker.ts", import.meta.url));
  const { worker } = owned;
  const audio = createPcmStream();
  let disposal: Promise<void> | null = null;
  let stopped: (() => void) | null = null;
  let asked = 0;
  const asks = new Map<
    number,
    { resolve: (answer: Answer) => void; reject: (error: Error) => void }
  >();
  const refuse = (why: string) => {
    for (const ask of asks.values()) ask.reject(new Error(why));
    asks.clear();
  };
  const ask = (type: string, more: object = {}): Promise<Answer> => {
    if (disposal) return Promise.reject(new Error("WASM-4 cartridge stopped"));
    const id = ++asked;
    return new Promise((resolve, reject) => {
      asks.set(id, { resolve, reject });
      worker.postMessage({ type, id, ...more });
    });
  };

  worker.onmessage = ({ data: message }: MessageEvent<WorkerMessage>) => {
    if (message.type === "stopped") stopped?.();
    else if (message.type === "disk") hear(message);
    else if (disposal) return;
    else if (message.type === "disk-result" || message.type === "state-result") {
      const waiting = asks.get(message.id);
      asks.delete(message.id);
      if (message.error) waiting?.reject(new Error(message.error));
      else waiting?.resolve(message);
    } else if (message.type === "audio") {
      try {
        audio.play(message.sampleRate, message.channels);
      } catch (error) {
        console.warn("[wasm4] Audio output unavailable", error);
      }
    } else {
      hear(message);
      if (message.type === "frame") worker.postMessage({ type: "next" });
    }
  };
  worker.onerror = (event) => {
    const message = event.message || "WASM-4 worker failed";
    refuse(message);
    if (!disposal) hear({ type: "error", message });
  };
  worker.postMessage({ type: "boot", ...boot, bytes: boot.bytes.slice() });

  const tell = (type: string) => () => {
    worker.postMessage({ type });
  };
  return {
    input(gamepads, x, y, buttons) {
      worker.postMessage({ type: "input", gamepads, x, y, buttons });
    },
    netplay(active, playerIndex) {
      worker.postMessage({ type: "netplay", active, playerIndex });
    },
    restart: tell("restart"),
    saveState: tell("save-state"),
    loadState: tell("load-state"),
    async exportState() {
      const { state } = await ask("export-state");
      if (!state) throw new Error("Cartridge returned no state snapshot");
      return state;
    },
    async importState(state) {
      await ask("import-state", { state });
    },
    exportDisk: async () => (await ask("export-disk")).bytes ?? new Uint8Array(),
    async importDisk(bytes) {
      await ask("import-disk", { bytes: bytes.slice() });
    },
    dispose: () =>
      (disposal ??= (async () => {
        refuse("WASM-4 cartridge stopped");
        audio.close();
        // What it says last is the disk it wrote; a worker that is broken
        // says nothing.
        const over = new Promise<void>((resolve) => {
          stopped = resolve;
          setTimeout(resolve, PATIENCE);
        });
        worker.postMessage({ type: "stop" });
        await over;
        await owned.dispose();
      })()),
  };
}

export const webWasm4: Wasm4Engine = { start };
