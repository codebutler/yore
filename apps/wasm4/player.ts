// WASM-4 cartridge player. Cartridge execution stays in a worker and its
// 160×160 pixels enter the ordinary Canvas path on every desktop renderer.
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { canvasBlitTarget } from "../../sdk/gui/canvas-surface.ts";
import { readBlob, writeBlob, mkdir, stat, appDataFolder } from "../../sdk/system/files.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { onPointer } from "../../sdk/system/screen.ts";
import { gamepadSnapshots } from "../../sdk/system/gamepads.ts";
import { pngBytesFromRgba } from "../../sdk/system/images.ts";
import {
  createWasm4Worker,
  createWasm4Audio,
  WASM4_HEIGHT,
  WASM4_WIDTH,
  type Wasm4SavedState,
  type Wasm4Worker,
  type Wasm4ConsoleState,
} from "../../sdk/lib/wasm4.ts";
import { wasm4Gamepads, wasm4Key } from "./wasm4-input.ts";
import { decodeLegacyWasm4Disk } from "./wasm4-disk-codec.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

/** Where carts keep their save disks: WASM-4's data folder. */
const diskDir = () => appDataFolder("wasm4");
const inputDebug = () => storage.getBool("yore.wasm4.inputDebug");

type WorkerMessage =
  | { readonly type: "frame"; readonly pixels: Uint8ClampedArray }
  | { readonly type: "ready" }
  | { readonly type: "stopped" }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "disk"; readonly bytes: Uint8Array }
  | {
      readonly type: "audio";
      readonly sampleRate: number;
      readonly channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
    }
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
    };

async function diskPath(name: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name));
  const id = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${diskDir()}/${id}.disk`;
}

export class Wasm4Console extends Canvas {
  readonly #blit = canvasBlitTarget(this);
  #worker: Wasm4Worker | null = null;
  #audio: ReturnType<typeof createWasm4Audio> | null = null;
  #generation = 0;
  #stateHandler: ((state: Wasm4ConsoleState) => void) | null = null;
  #noticeHandler: ((message: string) => void) | null = null;
  #diskWrites: Promise<unknown> = Promise.resolve();
  #nextDiskRequest = 0;
  readonly #diskRequests = new Map<
    number,
    { resolve: (bytes?: Uint8Array) => void; reject: (error: Error) => void }
  >();
  #nextStateRequest = 0;
  readonly #stateRequests = new Map<
    number,
    { resolve: (state?: Wasm4SavedState) => void; reject: (error: Error) => void }
  >();
  readonly #keys = new Set<string>();
  readonly #gamepads = [0, 0, 0, 0];
  readonly #remoteGamepads = [0, 0, 0, 0];
  #netplayActive = false;
  #netplayPlayerIndex = 0;
  #localInputHandler: ((mask: number) => void) | null = null;
  #virtualGamepad = 0;
  #lastFrame: Uint8ClampedArray | null = null;
  #lastInput = "";
  #mouseX = 32767;
  #mouseY = 32767;
  #buttons = 0;
  #activePointerId: number | null = null;

  constructor() {
    super();
    this.backing(WASM4_WIDTH, WASM4_HEIGHT)
      .pixelated()
      .opaque()
      .capturesInput()
      .keepFocused()
      .tabIndex(0)
      .noOutline()
      .grow()
      .minW(0)
      .minH(0);
    // The console claims no plain key for itself: it consumes the keys the
    // game maps (below), and any other (2, 4, R) goes on to the window's
    // Save, Load and Restart commands while a game is played. Without the
    // list, a control with a key handler claims every plain key.
    this.localKeys([]);
    this.onKeyStroke((event) => {
      const mapped = wasm4Key(event.code);
      if (inputDebug()) console.log("[wasm4-input] key", event.kind, event.key, event.code, mapped);
      if (!mapped || event.ctrl || event.alt || event.meta) return;
      if (event.kind === "down") this.#keys.add(event.code);
      else this.#keys.delete(event.code);
      this.#syncKeys();
      // Consume, not just prevent-default: a key the game maps (Numpad4 is
      // player 3's Left, and reports key "4") must not reach the window's
      // plain-key commands (Load State is "4").
      return { type: "consume" };
    });
    this.onPointer((event) => {
      if (!event.primary) return;
      if (event.phase === "down") {
        this.focus();
        this.#activePointerId = event.pointerId;
      }
      if (event.phase === "up" || event.phase === "cancel") this.#activePointerId = null;
      const rect = event.bounds;
      this.#mouseX = Math.max(
        0,
        Math.min(159, Math.floor(((event.clientX - rect.left) / rect.width) * 160)),
      );
      this.#mouseY = Math.max(
        0,
        Math.min(159, Math.floor(((event.clientY - rect.top) / rect.height) * 160)),
      );
      this.#buttons = event.buttons & 7;
      this.#sendInput();
      return { type: "prevent-default" };
    });
    this.onBlur(() => {
      this.#keys.clear();
      this.#buttons = 0;
      this.#syncKeys();
    });
    const pointerRelease = new AbortController();
    onPointer(
      (event) => {
        if (
          this.#activePointerId !== event.pointerId ||
          (event.phase !== "up" && event.phase !== "cancel" && event.phase !== "leave")
        )
          return;
        this.#activePointerId = null;
        this.#buttons = 0;
        this.#sendInput();
      },
      { signal: pointerRelease.signal },
    );
    this.own(() => {
      pointerRelease.abort();
    });
    this.own(() => this.stop());
  }

  #syncKeys(): void {
    this.#gamepads.fill(0);
    for (const code of this.#keys) {
      const mapped = wasm4Key(code);
      if (mapped)
        this.#gamepads[mapped.player] = (this.#gamepads[mapped.player] ?? 0) | mapped.button;
    }
    this.#sendInput();
  }

  #sendInput(): void {
    const physical = wasm4Gamepads(gamepadSnapshots());
    let gamepads: number[];
    if (this.#netplayActive) {
      const localMask =
        ((this.#gamepads[0] ?? 0) | (physical[0] ?? 0) | this.#virtualGamepad) & 0xf3;
      this.#localInputHandler?.(localMask);
      gamepads = this.#remoteGamepads.map((remote, index) =>
        index === this.#netplayPlayerIndex ? localMask : remote & 0xf3,
      );
    } else {
      gamepads = this.#gamepads.map(
        (buttons, index) =>
          buttons | (physical[index] ?? 0) | (index === 0 ? this.#virtualGamepad : 0),
      );
    }
    const signature = `${gamepads.join(",")}:${String(this.#mouseX)}:${String(this.#mouseY)}:${String(this.#buttons)}`;
    if (signature === this.#lastInput) return;
    this.#lastInput = signature;
    if (inputDebug())
      console.log("[wasm4-input] state", gamepads, this.#mouseX, this.#mouseY, this.#buttons);
    this.#worker?.worker.postMessage({
      type: "input",
      gamepads,
      x: this.#mouseX,
      y: this.#mouseY,
      buttons: this.#buttons,
    });
  }

  onLocalInput(handler: ((mask: number) => void) | null): this {
    this.#localInputHandler = handler;
    return this;
  }

  setNetplay(active: boolean, playerIndex = 0): this {
    this.#netplayActive = active;
    this.#netplayPlayerIndex = Math.max(0, Math.min(3, Math.trunc(playerIndex)));
    if (!active) this.#remoteGamepads.fill(0);
    this.#worker?.worker.postMessage({
      type: "netplay",
      active: this.#netplayActive,
      playerIndex: this.#netplayPlayerIndex,
    });
    this.#lastInput = "";
    this.#sendInput();
    return this;
  }

  setRemoteGamepad(playerIndex: number, mask: number): this {
    if (playerIndex < 0 || playerIndex >= 4) return this;
    this.#remoteGamepads[playerIndex] = mask & 0xf3;
    this.#sendInput();
    return this;
  }

  exportState(): Promise<Wasm4SavedState> {
    const worker = this.#worker?.worker;
    if (!worker) return Promise.reject(new Error("No cartridge is running"));
    const id = ++this.#nextStateRequest;
    return new Promise((resolve, reject) => {
      this.#stateRequests.set(id, {
        resolve: (state) => {
          if (!state) reject(new Error("Cartridge returned no state snapshot"));
          else resolve(state);
        },
        reject,
      });
      worker.postMessage({ type: "export-state", id });
    });
  }

  importState(state: Wasm4SavedState): Promise<void> {
    const worker = this.#worker?.worker;
    if (!worker) return Promise.reject(new Error("No cartridge is running"));
    const id = ++this.#nextStateRequest;
    return new Promise((resolve, reject) => {
      this.#stateRequests.set(id, {
        resolve: () => {
          resolve();
        },
        reject,
      });
      worker.postMessage({ type: "import-state", id, state });
    });
  }

  onState(handler: (state: Wasm4ConsoleState) => void): this {
    this.#stateHandler = handler;
    return this;
  }

  onNotice(handler: (message: string) => void): this {
    this.#noticeHandler = handler;
    return this;
  }

  saveState(): this {
    this.#worker?.worker.postMessage({ type: "save-state" });
    return this;
  }

  loadState(): this {
    this.#worker?.worker.postMessage({ type: "load-state" });
    return this;
  }

  restart(): this {
    this.#worker?.worker.postMessage({ type: "restart" });
    return this;
  }

  /** Held on-screen controls use the same input path as keys and controllers. */
  virtualGamepad(mask: number): this {
    this.#virtualGamepad = mask & 0xf3;
    this.#sendInput();
    return this;
  }

  #diskCommand(
    type: "export-disk" | "import-disk",
    bytes?: Uint8Array,
  ): Promise<Uint8Array | undefined> {
    const worker = this.#worker?.worker;
    if (!worker) return Promise.reject(new Error("No cartridge is running"));
    const id = ++this.#nextDiskRequest;
    return new Promise((resolve, reject) => {
      this.#diskRequests.set(id, { resolve, reject });
      worker.postMessage(type === "import-disk" ? { type, id, bytes } : { type, id });
    });
  }

  async exportDisk(): Promise<Uint8Array> {
    const bytes = await this.#diskCommand("export-disk");
    await this.#diskWrites;
    return bytes ?? new Uint8Array();
  }

  async importDisk(bytes: Uint8Array): Promise<void> {
    await this.#diskCommand("import-disk", bytes.slice());
    await this.#diskWrites;
  }

  framePng(): Uint8Array {
    if (!this.#lastFrame) throw new Error("No cartridge frame is available");
    return pngBytesFromRgba(WASM4_WIDTH, WASM4_HEIGHT, this.#lastFrame);
  }

  #state(state: Wasm4ConsoleState): void {
    this.#stateHandler?.(state);
  }

  openCart(bytes: Uint8Array, diskName: string): this {
    if (this.lifecycle !== "mounted") throw new Error("WASM-4 console is not mounted");
    this.stop();
    const generation = this.#generation;
    this.#state({ phase: "loading" });
    void (async () => {
      const path = await diskPath(diskName);
      let disk: Uint8Array | null = null;
      try {
        if (await stat(path)) disk = new Uint8Array(await (await readBlob(path)).arrayBuffer());
      } catch (error) {
        console.warn("[wasm4] Could not read cartridge disk", error);
      }
      if (!disk) {
        const legacyKey = `${diskName}-disk`;
        const legacy = storage.get(legacyKey);
        if (legacy !== null) {
          disk = decodeLegacyWasm4Disk(legacy);
          if (disk) {
            try {
              if (!(await stat(diskDir()))) await mkdir(diskDir());
              await writeBlob(path, disk);
              storage.remove(legacyKey);
            } catch (error) {
              console.warn("[wasm4] Could not migrate cartridge disk", error);
            }
          }
        }
      }
      if (generation !== this.#generation) return;
      const owned = createWasm4Worker();
      this.#worker = owned;
      this.#audio = createWasm4Audio();
      owned.worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
        const message = event.data;
        // A cartridge may write its disk during its final update. Drain that
        // message even after a new cart has replaced its visible surface.
        if (message.type === "disk") {
          this.#diskWrites = this.#diskWrites
            .then(async () => {
              if (!(await stat(diskDir()))) await mkdir(diskDir());
              await writeBlob(path, message.bytes);
            })
            .catch((error: unknown) =>
              console.warn("[wasm4] Could not save cartridge disk", error),
            );
          return;
        }
        if (message.type === "stopped") {
          void owned.dispose();
          return;
        }
        if (generation !== this.#generation) return;
        if (message.type === "disk-result") {
          const request = this.#diskRequests.get(message.id);
          if (!request) return;
          this.#diskRequests.delete(message.id);
          if (message.error) request.reject(new Error(message.error));
          else request.resolve(message.bytes);
          return;
        }
        if (message.type === "state-result") {
          const request = this.#stateRequests.get(message.id);
          if (!request) return;
          this.#stateRequests.delete(message.id);
          if (message.error) request.reject(new Error(message.error));
          else request.resolve(message.state);
          return;
        }
        if (message.type === "ready") {
          if (this.#netplayActive) {
            owned.worker.postMessage({
              type: "netplay",
              active: true,
              playerIndex: this.#netplayPlayerIndex,
            });
          }
          this.#state({ phase: "playing" });
          this.#lastInput = "";
          this.#sendInput();
        } else if (message.type === "frame") {
          this.#lastFrame = message.pixels.slice();
          this.#blit.blitPixels(
            { width: WASM4_WIDTH, height: WASM4_HEIGHT, data: message.pixels },
            0,
            0,
          );
          this.#sendInput();
          owned.worker.postMessage({ type: "next" });
        } else if (message.type === "audio") {
          try {
            this.#audio?.play(message.sampleRate, message.channels);
          } catch (error) {
            console.warn("[wasm4] Audio output unavailable", error);
          }
        } else if (message.type === "trace") {
          console.log("[wasm4]", message.message);
        } else if (message.type === "notice") {
          this.#noticeHandler?.(message.message);
        } else {
          this.#state({ phase: "error", message: message.message });
        }
      };
      owned.worker.onerror = (event) => {
        if (generation === this.#generation) {
          for (const request of this.#diskRequests.values())
            request.reject(new Error(event.message || "WASM-4 worker failed"));
          this.#diskRequests.clear();
          for (const request of this.#stateRequests.values())
            request.reject(new Error(event.message || "WASM-4 worker failed"));
          this.#stateRequests.clear();
          this.#state({
            phase: "error",
            message: event.message || "WASM-4 worker failed",
          });
        }
      };
      owned.worker.postMessage({
        type: "boot",
        bytes: bytes.slice(),
        diskName,
        disk,
        debug: inputDebug(),
      });
    })().catch((error: unknown) => {
      if (generation === this.#generation)
        this.#state({
          phase: "error",
          message: error instanceof Error ? error.message : String(error),
        });
    });
    return this;
  }

  stop(): this {
    this.#generation++;
    for (const request of this.#diskRequests.values())
      request.reject(new Error("WASM-4 cartridge stopped"));
    this.#diskRequests.clear();
    for (const request of this.#stateRequests.values())
      request.reject(new Error("WASM-4 cartridge stopped"));
    this.#stateRequests.clear();
    const owned = this.#worker;
    this.#worker = null;
    this.#audio?.close();
    this.#audio = null;
    if (owned) {
      owned.worker.postMessage({ type: "stop" });
      // The stop acknowledgement follows any queued disk write. A broken
      // worker cannot hold the resource forever.
      setTimeout(() => void owned.dispose(), 1_000);
    }
    this.#keys.clear();
    this.#gamepads.fill(0);
    this.#virtualGamepad = 0;
    this.#lastFrame = null;
    this.#lastInput = "";
    this.#buttons = 0;
    this.#activePointerId = null;
    this.#state({ phase: "idle" });
    return this;
  }
}
