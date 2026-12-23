// A cartridge runs off the UI thread. The host acknowledges each pixel frame,
// bounding the queue at one frame across browser and native Skia presenters.
import { Wasm4Runtime, type Wasm4SavedState } from "../platform/vendors/wasm4-runtime.ts";
import { Wasm4Apu, WASM4_AUDIO_RATE } from "../platform/vendors/wasm4-apu.ts";
import { Wasm4InputLatch } from "./wasm4-input-latch.ts";

type HostMessage =
  | {
      readonly type: "boot";
      readonly bytes: Uint8Array;
      readonly diskName: string;
      readonly disk: Uint8Array | null;
      readonly debug?: boolean;
    }
  | { readonly type: "next" }
  | {
      readonly type: "input";
      readonly gamepads: readonly number[];
      readonly x: number;
      readonly y: number;
      readonly buttons: number;
    }
  | { readonly type: "restart" }
  | { readonly type: "save-state" }
  | { readonly type: "load-state" }
  | { readonly type: "export-disk"; readonly id: number }
  | { readonly type: "import-disk"; readonly id: number; readonly bytes: Uint8Array }
  | { readonly type: "netplay"; readonly active: boolean; readonly playerIndex: number }
  | { readonly type: "export-state"; readonly id: number }
  | { readonly type: "import-state"; readonly id: number; readonly state: Wasm4SavedState }
  | { readonly type: "stop" };

type WorkerMessage =
  | { readonly type: "frame"; readonly pixels: Uint8ClampedArray }
  | { readonly type: "ready" }
  | { readonly type: "stopped" }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "disk"; readonly name: string; readonly bytes: Uint8Array }
  | { readonly type: "trace"; readonly message: string }
  | { readonly type: "notice"; readonly message: string }
  | {
      readonly type: "disk-result";
      readonly id: number;
      readonly bytes?: Uint8Array;
      readonly error?: string;
    }
  | {
      readonly type: "state-result";
      readonly id: number;
      readonly state?: Wasm4SavedState;
      readonly error?: string;
    }
  | {
      readonly type: "audio";
      readonly sampleRate: number;
      readonly channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
    };

interface WorkerScope {
  onmessage: ((event: MessageEvent<HostMessage>) => void) | null;
  postMessage(message: WorkerMessage, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;
let runtime: Wasm4Runtime | null = null;
let apu: Wasm4Apu | null = null;
let savedState: { state: Wasm4SavedState; visiting: boolean } | null = null;
let restarting: Promise<void> | null = null;
let stopped = false;
let pending = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const input = new Wasm4InputLatch();
let debug = false;

function fail(error: unknown): void {
  pending = false;
  scope.postMessage({
    type: "error",
    message: error instanceof Error ? error.message : String(error),
  });
}

function frame(): void {
  timer = null;
  if (stopped || pending || restarting || !runtime) return;
  try {
    const sample = input.sample();
    runtime.input(sample.gamepads, sample.x, sample.y, sample.buttons);
    const pixels = runtime.update();
    apu?.tick();
    if (apu?.active()) {
      const channels = apu.render();
      scope.postMessage(
        { type: "audio", sampleRate: WASM4_AUDIO_RATE, channels },
        channels.map((channel) => channel.buffer),
      );
    } else {
      // The worklet's sample clock runs even across silence. Advance it so a
      // later tone starts at the current time instead of an old sample index.
      apu?.render();
    }
    pending = true;
    scope.postMessage({ type: "frame", pixels }, [pixels.buffer]);
  } catch (error) {
    fail(error);
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "stop") {
    stopped = true;
    runtime = null;
    apu = null;
    savedState = null;
    if (timer) clearTimeout(timer);
    timer = null;
    scope.postMessage({ type: "stopped" });
    return;
  }
  if (message.type === "input") {
    if (debug)
      scope.postMessage({
        type: "trace",
        message: `input ${message.gamepads.join(",")} ${String(message.x)},${String(message.y)} ${String(message.buttons)}`,
      });
    input.update(message.gamepads, message.x, message.y, message.buttons);
    return;
  }
  if (message.type === "next") {
    pending = false;
    if (!timer) timer = setTimeout(frame, 1000 / 60);
    return;
  }
  if (message.type === "save-state") {
    try {
      savedState = runtime ? { state: runtime.saveState(), visiting: runtime.visiting } : null;
      scope.postMessage({ type: "notice", message: "State saved" });
    } catch (error) {
      fail(error);
    }
    return;
  }
  if (message.type === "load-state") {
    try {
      if (!savedState) {
        scope.postMessage({ type: "notice", message: "Save a state first" });
        return;
      }
      runtime?.restoreState(savedState.state, savedState.visiting);
      apu = new Wasm4Apu();
      scope.postMessage({ type: "notice", message: "State loaded" });
    } catch (error) {
      fail(error);
    }
    return;
  }
  if (message.type === "export-disk") {
    try {
      if (!runtime) throw new Error("No cartridge is running");
      scope.postMessage({ type: "disk-result", id: message.id, bytes: runtime.ownDisk() });
    } catch (error) {
      scope.postMessage({ type: "disk-result", id: message.id, error: String(error) });
    }
    return;
  }
  if (message.type === "import-disk") {
    try {
      if (!runtime) throw new Error("No cartridge is running");
      if (restarting) throw new Error("Cartridge is restarting");
      runtime.replaceDisk(message.bytes);
      if (runtime.visiting) {
        scope.postMessage({ type: "disk-result", id: message.id });
        scope.postMessage({
          type: "notice",
          message: "Disk saved; it is there when you restart",
        });
        return;
      }
      if (timer) clearTimeout(timer);
      timer = null;
      restarting = runtime.restart();
      void restarting.then(
        () => {
          restarting = null;
          pending = false;
          apu = new Wasm4Apu();
          scope.postMessage({ type: "disk-result", id: message.id });
          scope.postMessage({ type: "notice", message: "Disk imported; cartridge restarted" });
          frame();
        },
        (error: unknown) => {
          restarting = null;
          scope.postMessage({ type: "disk-result", id: message.id, error: String(error) });
          fail(error);
        },
      );
    } catch (error) {
      scope.postMessage({ type: "disk-result", id: message.id, error: String(error) });
    }
    return;
  }
  if (message.type === "netplay") {
    runtime?.setNetplay(message.active, message.playerIndex);
    return;
  }
  if (message.type === "export-state") {
    try {
      if (!runtime) throw new Error("No cartridge is running");
      scope.postMessage({ type: "state-result", id: message.id, state: runtime.saveState() });
    } catch (error) {
      scope.postMessage({ type: "state-result", id: message.id, error: String(error) });
    }
    return;
  }
  if (message.type === "import-state") {
    try {
      if (!runtime) throw new Error("No cartridge is running");
      // Another player's, to play on together.
      runtime.restoreState(message.state, true);
      apu = new Wasm4Apu();
      scope.postMessage({ type: "state-result", id: message.id });
    } catch (error) {
      scope.postMessage({ type: "state-result", id: message.id, error: String(error) });
    }
    return;
  }
  if (message.type === "restart") {
    if (!runtime || restarting) return;
    if (timer) clearTimeout(timer);
    timer = null;
    restarting = runtime.restart();
    void restarting.then(
      () => {
        restarting = null;
        pending = false;
        apu = new Wasm4Apu();
        scope.postMessage({ type: "notice", message: "Cartridge restarted" });
        frame();
      },
      (error: unknown) => {
        restarting = null;
        fail(error);
      },
    );
    return;
  }
  {
    stopped = false;
    debug = message.debug === true;
    savedState = null;
    apu = new Wasm4Apu();
    runtime = new Wasm4Runtime(message.diskName, {
      readDisk: () => message.disk,
      writeDisk: (name, bytes) => {
        scope.postMessage({ type: "disk", name, bytes }, [bytes.buffer]);
      },
      tone: (frequency, duration, volume, flags) => apu?.tone(frequency, duration, volume, flags),
      trace: (trace) => {
        scope.postMessage({ type: "trace", message: trace });
      },
    });
    void runtime.load(message.bytes).then(() => {
      if (stopped) return;
      scope.postMessage({ type: "ready" });
      frame();
    }, fail);
  }
};
