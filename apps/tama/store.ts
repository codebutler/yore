// Tama's app state + operations (view-free per gui-apps.md). Owns the
// emulation worker (spawn/init/teardown), the bundled ROM boot, state
// persistence under /Home/Library/Tama/, and the buzzer (a square-wave
// oscillator on the shared audio graph, driven by worker sound messages).
//
// The P1 program ROM (tama.b) ships with the app (apps/tama/tama.b) and
// boots automatically — no bring-your-own step. A user can still swap in a
// different dump via "Open With ▸ Tama" on a .b file (installRomFrom), which
// persists to /Home/Library/Tama/ and takes precedence over the bundled ROM.

import { signal } from "../../sdk/std/signal.ts";
import { readBlob, mkdir, write } from "../../sdk/system/files.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { plausibleRomSize } from "./rom.ts";

const LIB_DIR = "/Home/Library/Tama";
const ROM_PATH = `${LIB_DIR}/tama.b`; // user-swapped ROM (overrides bundled)
const STATE_PATH = `${LIB_DIR}/state.tamasave`;

// The bundled ROM, served as a static file next to this module.
const BUNDLED_ROM_URL = new URL("./tama.b", import.meta.url);

export type TamaStatus = "booting" | "running" | "error";

export interface TamaFrame {
  rows: Uint32Array; // 16 rows; bit (31-x) set = LCD pixel (x, y) on
  icons: Uint8Array; // 8 bezel icons
}

type OutMsg =
  | { t: "ready" }
  | { t: "error"; message: string }
  | { t: "frame"; rows: ArrayBuffer; icons: ArrayBuffer }
  | { t: "sound"; freq: number }
  | { t: "state"; buf: ArrayBuffer; reason: "auto" | "request" };

// Structural view of sdk/platform/audio.ts (typed at the import seam per
// gui-apps.md).
interface AudioGraph {
  ctx: { createOscillator(): OscillatorNode; createGain(): GainNode; currentTime: number };
  master: GainNode;
}
interface OscillatorNode {
  type: string;
  frequency: { value: number };
  connect(node: GainNode): void;
  start(): void;
  stop(): void;
}
interface GainNode {
  gain: { value: number };
  connect(node: GainNode): void;
  disconnect(): void;
}

export class TamaStore {
  /** The Tama window these dialogs belong to — ROM errors and the reset
   *  confirm are questions about THIS device, so they open as sheets on it. */
  readonly #win: Window | null;

  readonly status = signal<TamaStatus>("booting");
  readonly error = signal("");
  readonly frame = signal<TamaFrame | null>(null);
  readonly muted = signal(false);

  #worker: Worker | null = null;
  #audio: { osc: OscillatorNode; gain: GainNode } | null = null;
  #freq = -1;
  #saveWaiters: (() => void)[] = [];
  #disposed = false;

  constructor(win: Window | null) {
    this.#win = win;
  }

  /** Cold boot: load the ROM (a user-swapped dump if present, else the
   *  bundled one) and resume from the last snapshot. */
  async boot(): Promise<void> {
    const rom = await this.#loadRom();
    if (!rom) {
      this.error.set("Tama's ROM is missing from this build.");
      this.status.set("error");
      return;
    }
    let state: ArrayBuffer | null = null;
    try {
      state = await (await readBlob(STATE_PATH)).arrayBuffer();
    } catch {
      /* first run — boot fresh */
    }
    this.#start(rom, state);
  }

  /** The active ROM bytes: a user-swapped dump in the VFS wins; otherwise the
   *  ROM bundled alongside the app. Null only if the bundled file is absent. */
  async #loadRom(): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await (await readBlob(ROM_PATH)).arrayBuffer());
    } catch {
      /* no user ROM — fall through to the bundled one */
    }
    try {
      const res = await fetch(BUNDLED_ROM_URL);
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch {
      /* offline / missing — reported by the caller */
    }
    return null;
  }

  /** Swap in a different dump (double-clicked .b file → "Open With ▸ Tama"):
   *  size-check, copy into /Home/Library/Tama/ (overriding the bundled ROM),
   *  and boot it fresh. */
  async installRomFrom(path: string): Promise<void> {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await (await readBlob(path)).arrayBuffer());
    } catch {
      await alertDialog(`Couldn't read ${path}.`, { parent: this.#win, title: "Tama" });
      return;
    }
    if (!plausibleRomSize(bytes.byteLength)) {
      await alertDialog(
        `That file doesn't look like a Tamagotchi P1 ROM (expected a 12,288-byte tama.b dump; got ${bytes.byteLength} bytes).`,
        { parent: this.#win, title: "Tama" },
      );
      return;
    }
    await mkdir(LIB_DIR).catch(() => {});
    const blob = new Blob([bytes as BlobPart], { type: "application/octet-stream" });
    await write(ROM_PATH, {
      type: "file",
      blob,
      mime: "application/octet-stream",
      size: blob.size,
      origName: "tama.b",
      versioning: false,
    });
    this.#start(bytes, null); // a fresh ROM starts a fresh pet
  }

  /** Restart the egg from scratch (the device's reset button). */
  async reset(): Promise<void> {
    if (this.status.get() !== "running") return;
    const ok = await confirmDialog(
      "Reset the Tamagotchi? The current pet and its progress are lost — a new egg appears.",
      { parent: this.#win, title: "Tama", okLabel: "Reset" },
    );
    if (!ok) return;
    const rom = await this.#loadRom();
    if (rom) this.#start(rom, null);
  }

  /** Momentary press (pointer down/up on the on-screen buttons). */
  button(btn: 0 | 1 | 2, down: boolean): void {
    this.#worker?.postMessage({ t: "button", btn, down });
    if (down) this.#unlockAudio();
  }

  /** Timed press+release (keyboard taps). */
  tap(btn: 0 | 1 | 2): void {
    this.#worker?.postMessage({ t: "tap", btn });
    this.#unlockAudio();
  }

  /** Apply frequency/mute to the buzzer gain. Reads the muted signal, so an
   *  owned effect(() => store.syncSound()) re-runs it when the toggle flips. */
  syncSound(): void {
    const muted = this.muted.get();
    const a = this.#audio;
    if (!a) return;
    const playing = this.#freq > 0 && !muted;
    if (playing) a.osc.frequency.value = this.#freq;
    a.gain.gain.value = playing ? 0.12 : 0;
  }

  /** Flush a final snapshot and stop everything (app quit). */
  dispose(): void {
    this.#disposed = true;
    const w = this.#worker;
    if (w && this.status.get() === "running") {
      // Ask for a last snapshot; give the reply 500ms before terminating.
      const stop = () => this.#stopWorker();
      const timer = setTimeout(stop, 500);
      this.#saveWaiters.push(() => {
        clearTimeout(timer);
        stop();
      });
      w.postMessage({ t: "save" });
    } else {
      this.#stopWorker();
    }
    this.#stopAudio();
  }

  #start(rom: Uint8Array, state: ArrayBuffer | null): void {
    this.#stopWorker();
    this.status.set("booting");
    const w = new Worker(new URL("./tama-worker.ts", import.meta.url), { type: "module" });
    this.#worker = w;
    w.onmessage = (e: { data: OutMsg }) => this.#onMessage(e.data);
    w.onerror = () => {
      this.error.set("The emulator worker crashed.");
      this.status.set("error");
      this.#stopWorker();
    };
    const buf = rom.slice().buffer;
    w.postMessage({ t: "init", rom: buf, state }, state ? [buf, state] : [buf]);
  }

  #onMessage(msg: OutMsg): void {
    switch (msg.t) {
      case "ready":
        this.status.set("running");
        break;
      case "error":
        this.error.set(msg.message);
        this.status.set("error");
        break;
      case "frame":
        this.frame.set({ rows: new Uint32Array(msg.rows), icons: new Uint8Array(msg.icons) });
        break;
      case "sound":
        this.#freq = msg.freq;
        this.syncSound();
        break;
      case "state": {
        void this.#persistState(msg.buf);
        if (msg.reason === "request") {
          const waiters = this.#saveWaiters.splice(0);
          for (const fn of waiters) fn();
        }
        break;
      }
    }
  }

  async #persistState(buf: ArrayBuffer): Promise<void> {
    try {
      await mkdir(LIB_DIR).catch(() => {});
      const blob = new Blob([buf], { type: "application/octet-stream" });
      // versioning:false — autosaves every 20s would otherwise churn the
      // VFS version-history store with near-identical snapshots.
      await write(STATE_PATH, {
        type: "file",
        blob,
        mime: "application/octet-stream",
        size: blob.size,
        origName: "state.tamasave",
        versioning: false,
      });
    } catch {
      /* persistence is best-effort; the pet keeps running in memory */
    }
  }

  #stopWorker(): void {
    this.#worker?.terminate();
    this.#worker = null;
    if (!this.#disposed) this.frame.set(null);
  }

  // ── Buzzer ──────────────────────────────────────────────────────
  // One square-wave oscillator on the shared master gain; the worker's
  // sound messages set frequency + on/off. Created lazily on the first
  // button press (a user gesture, so the AudioContext may start).

  #unlockAudio(): void {
    if (this.#audio || this.#disposed) return;
    void (async () => {
      try {
        const audio = (await import("../../sdk/platform/audio.ts")) as unknown as {
          ensureAudio(): void;
          getAudioCtx(): AudioGraph["ctx"];
          getMasterGain(): GainNode;
        };
        audio.ensureAudio();
        const ctx = audio.getAudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        gain.gain.value = 0;
        osc.connect(gain);
        gain.connect(audio.getMasterGain());
        osc.start();
        this.#audio = { osc, gain };
        this.syncSound();
      } catch {
        /* no audio in this environment — the pet is just silent */
      }
    })();
  }

  #stopAudio(): void {
    const a = this.#audio;
    this.#audio = null;
    if (!a) return;
    try {
      a.gain.gain.value = 0;
      a.osc.stop();
      a.gain.disconnect();
    } catch {
      /* already torn down */
    }
  }
}
