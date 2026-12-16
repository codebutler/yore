import { promiseFrom } from "../../sdk/std/promise.ts";
// tic80-window.ts — the driver for TIC-80. The toolkit view (view.ts) builds
// the letterboxed stage host and hands it here as a Box; this file owns
// the boot/error overlays, the cart-folder seeding, and the boot/reboot
// lifecycle. Canvas realization, focus/refocus, input routing, and the
// OffscreenCanvas handoff stay inside the retained renderer. Boot / openFile's
// reboot / teardown are
// serialized onto one lifecycle queue here — see `serialize` below for why the
// engine-level guard alone can't hold that line. The emulator itself runs
// OFF-thread:
// engine.ts spawns the worker, transfers the retained Canvas, forwards input,
// plays the worker's PCM, and
// runs the sync-VFS servicer.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage and overlays are direct Widget composition;
// only the retained Canvas capability owns the emulator canvas.
//
// The console's filesystem IS the VFS folder /Home/TIC-80, live: TIC-80's
// persist dir is a VFSFS mount serviced by engine.ts (#660), so `dir` lists the
// folder directly and every in-console save writes straight through — no seed,
// no snapshot mirror. On first launch ever the bundled cartridges are copied
// into /Home/TIC-80 (Filer deletes then stick). Engine config is diverted to a
// hidden /Home/Library/tic80 by the servicer's path routing.

import { getProc } from "../../sdk/system/apps.ts";
import { write, readBlob, appDataFolder } from "../../sdk/system/files.ts";
import { readVfsTree, ensureVfsDir } from "../../sdk/lib/wasm-fs.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import {
  acquireSlot,
  releaseSlot,
  EngineBusyError,
  isBootCancelled,
} from "../../sdk/lib/emscripten.ts";
import {
  Box,
  Canvas,
  Icon,
  hexColor as hex,
  type KeyStrokeSample,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { bootEngine, shutdownEngine, getInstance, typeCommand } from "./engine.ts";
import type { Tic80TouchKey, Tic80TouchKeyHandler } from "./view.ts";

class Tic80InputCanvas extends Canvas {
  #keyListeners: Array<(sample: KeyStrokeSample) => unknown> = [];
  override onKeyStroke(handler: Parameters<Canvas["onKeyStroke"]>[0]): this {
    this.#keyListeners.push(handler);
    return super.onKeyStroke(handler);
  }
  sendVirtualKey(kind: "down" | "up", spec: Tic80TouchKey): void {
    const sample: KeyStrokeSample = {
      kind,
      key: spec.key,
      code: spec.code,
      keyCode: spec.keyCode,
      location: 0,
      repeat: false,
      composing: false,
      inText: false,
      inLocalControl: false,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
    };
    for (const listener of this.#keyListeners) listener(sample);
  }
}

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

// The VFS folder that IS TIC-80's filesystem (carts and engine config): its
// data folder.
const ticDir = () => appDataFolder("tic80");

// Bundled cartridges (vendor/tic80/carts/ — see SOURCE.md there for the
// per-cart license/provenance table). Copied into /Home/TIC-80 only when that
// folder doesn't exist yet.
const BUNDLED_CARTS = ["8_bit_panda.tic", "wolf_80.tic", "grow_quickly.tic", "nibiruman.tic"];

// TIC-80's full frame (240×136 screen + built-in border) — the 16:9 aspect the
// displayed canvas is always fitted to.
const FRAME_W = 256;
const FRAME_H = 144;

export interface Tic80Driver {
  /** Start-menu launch / re-show: boot (or focus) the runtime. */
  boot(): Promise<boolean>;
  /** file-opener entry point (.tic cartridge) — reboot + load + run. */
  openFile(entry: unknown): Promise<void>;
  teardown(): Promise<void>;
}

export function createTic80Driver(
  host: Box,
  bindTouchKeys?: (handler: Tic80TouchKeyHandler) => void,
): Tic80Driver {
  let engineCanvas: Tic80InputCanvas | null = null;
  bindTouchKeys?.((kind, spec) => {
    engineCanvas?.sendVirtualKey(kind, spec);
  });
  const stage = new Box()
    .relative()
    .clip()
    .fill()
    .background(hex("#1a1c2c"))
    .flexRow()
    .items("center")
    .justify("center");
  const idleOverlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .align("center")
    .p(24)
    .background(hex("#1a1c2c"))
    .foreground(hex("#94b0c2"))
    .children([
      new Icon("tic80").w(44).h(44).opacity(0.85),
      new Text("Booting TIC-80…").style("inline").m(0).size(18).letterSpacing(0.04),
    ]);
  const errorMsg = new Text("TIC-80 failed to start.")
    .style("inline")
    .m(0)
    .size(18)
    .letterSpacing(0.04)
    .foreground(hex("#b13e53"));
  const errorOverlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .align("center")
    .p(24)
    .background(hex("#1a1c2c"))
    .foreground(hex("#94b0c2"))
    .display("none")
    .children([new Icon("info-box").w(44).h(44).opacity(0.85), errorMsg]);
  stage.children([idleOverlay, errorOverlay]);
  host.child(stage);

  // The retained Canvas for the current boot — rebuilt on every (re)boot,
  // since rendering control cannot be transferred a second time.

  // Sizing: the canvas always displays at TIC-80's 16:9 frame, aspect-fitted
  // inside the stage (which letterboxes). The OffscreenCanvas backing store is
  // worker-owned (TIC-80 drives it); here we only size the CSS box. No SDL
  // resize dispatch — SDL isn't on this thread to hear it, which is also what
  // sidesteps the prebuilt glue's dpr>1 external-resize bug (see
  // .claude/rules/sdl-emscripten.md § "Old prebuilt glues can't external-size").
  // CSS scaling of the worker-rendered frame is nearest-neighbor on chunky
  // pixels, which is fine.
  function fitBox(): void {
    const canvas = engineCanvas;
    if (!canvas || stage.lifecycle !== "mounted") return;
    const bounds = stage.measure();
    const s = Math.min(bounds.width / FRAME_W, bounds.height / FRAME_H);
    if (s <= 0) return;
    canvas.w(Math.round(FRAME_W * s)).h(Math.round(FRAME_H * s));
  }
  stage.onResize(() => {
    fitBox();
  });

  // First launch ever: create the data folder and copy the bundled carts in. A
  // folder that already HAS carts is left as the user keeps it. (Gate on actual
  // contents, not stat — stat resolves truthy for a not-yet-created dir.)
  async function ensureTicDir(): Promise<void> {
    const existing = await readVfsTree(ticDir()).catch(() => []);
    if (existing.length) return;
    await ensureVfsDir(ticDir());
    for (const name of BUNDLED_CARTS) {
      try {
        const res = await fetch(new URL("../../vendor/tic80/carts/" + name, import.meta.url));
        if (!res.ok) throw new Error("HTTP " + String(res.status));
        const blob = await res.blob();
        await write(ticDir() + "/" + name, {
          type: "file",
          blob,
          mime: "application/octet-stream",
          size: blob.size,
          origName: name,
        });
      } catch (e) {
        console.warn("[tic80] bundled cart seed failed:", name, e);
      }
    }
  }

  // Every runtime lifecycle step (boot, openFile's reboot, teardown) runs on
  // this one chain, so only one of them is ever in flight.
  //
  // The guard they all share — engine.ts's `getInstance()` — only reports a
  // COMPLETED boot, so it cannot see a boot that is still starting. Unserialized,
  // two boots both pass that guard: the second detaches the <canvas> the first
  // had already transferred offscreen, builds a fresh one, and then gets the
  // FIRST boot's promise handed back (engine.ts dedups on `bootPromise`) — so
  // the worker keeps rendering into the detached canvas and the visible one
  // stays blank forever. Opening a .tic cartridge while TIC-80 isn't running is
  // exactly that sequence: onShow starts a boot, openFile immediately starts
  // another. Queueing makes the second operation AWAIT the first instead of
  // racing it, which is also what keeps the host/canvas teardown below out of
  // reach of a boot that still owns that canvas.
  let bootGeneration = 0;
  let closed = false;
  // Teardown can close this owner while a queued boot or file operation awaits.
  function isClosed(): boolean {
    return closed;
  }
  let lifecycle: Promise<unknown> = Promise.resolve();
  function serialize<T>(op: () => Promise<T>): Promise<T> {
    const next = lifecycle.then(op);
    // The chain itself must never reject (a failed op would poison every later
    // one); callers still see their own op's rejection through `next`.
    lifecycle = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  // Boot the runtime into the window (no-op focus when already running).
  // Returns true once an engine is running, false if boot bailed — the caller
  // uses this to keep or release the emulator slot. Owns that slot: only one
  // SDL/emscripten engine (DOOM/ScummVM/TIC-80) can run at a time.
  async function bootInner(): Promise<boolean> {
    if (isClosed()) return false;
    try {
      acquireSlot("tic80", "TIC-80");
    } catch (e) {
      if (e instanceof EngineBusyError) {
        await alertDialog(`Only one emulator can run at a time. Quit ${e.holderLabel} first.`, {
          title: "Can't start TIC-80",
          parent: null, // centered screen modal, not a sheet on the running emulator
          // Goes with the app when it is killed or quit.
          signal: getProc("tic80").signal,
        });
        return false;
      }
      throw e;
    }

    // Hold the slot only while an engine is actually running; release it on any
    // bail-out. A live engine is released later by onQuit → teardown.
    let running = false;
    const generation = bootGeneration;
    try {
      const live = getInstance();
      if (live) {
        queueMicrotask(() => live.host.focus());
        running = true;
        return true;
      }

      idleOverlay.display("flex");
      errorOverlay.display("none");

      // Ensure the data folder exists before boot, seeded with the bundled
      // carts on first launch. The guest reads it live via the VFSFS mount —
      // no seed-into-FS step.
      await ensureTicDir();
      if (isClosed() || generation !== bootGeneration) return false;

      try {
        // A fresh retained Canvas per boot: the previous one's rendering
        // control was transferred offscreen and cannot be handed out again.
        if (engineCanvas) {
          stage.remove(engineCanvas);
          engineCanvas.dispose();
          engineCanvas = null;
        }
        const canvas = new Tic80InputCanvas()
          // The console framebuffer has no alpha (measured: min alpha 255).
          .opaque()
          .display("block")
          .tabIndex(-1)
          .capturesInput()
          .keepFocused()
          .imageRendering("pixelated")
          .background(hex("#1a1c2c"))
          .noOutline()
          .opacity(0)
          .onRightClick(() => {});
        engineCanvas = canvas;
        stage.child(canvas);
        fitBox();
        if (isClosed() || generation !== bootGeneration) return false;

        await bootEngine({ host: canvas });
        canvas.opacity(1);
        idleOverlay.display("none");
        running = true;
        return true;
      } catch (err) {
        if (isBootCancelled(err)) return false;
        console.warn("[tic80] boot failed:", err);
        idleOverlay.display("none");
        errorOverlay.display("flex");
        errorMsg.text(
          "TIC-80 failed to start: " +
            String((err as { message?: unknown } | null)?.message || err),
        );
        return false;
      }
    } finally {
      // Quit already released the slot in teardown. A stale finally must
      // not clear a claim a later launch of the same id just re-acquired.
      if (!running && !isClosed()) releaseSlot("tic80");
    }
  }

  // file-opener entry point for .tic cartridges. The cart is written into
  // TIC-80's filesystem (under its plain name) and loaded+run via synthesized
  // console input. A running session is rebooted first — a running game would
  // swallow the keystrokes (same reboot semantics as DOSBox's openFile).
  async function openFile(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path?: string; origName?: string; name?: string } | null;
    if (!entry?.path || isClosed()) return;
    const name = ticName(entry.origName || entry.name || "cart.tic");
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await (await readBlob(entry.path)).arrayBuffer());
    } catch (err) {
      console.warn("[tic80] cart read failed:", err);
      return;
    }

    // teardown → write → boot is ONE queued operation: the "is something
    // running?" decision and the reboot it implies must not be split by a boot
    // queued in between (the launch that showed this window is normally already
    // ahead of us in the queue — we run after it has fully settled, so the
    // reboot really does replace it with a fresh host + fresh canvas).
    if (isClosed()) return;
    const booted = await serialize(async () => {
      if (isClosed()) return false;
      if (getInstance()) teardownInner();
      // Write the cart into the carts folder — it's the live guest FS, so the
      // console sees it immediately (no bridge, no seed).
      await write(ticDir() + "/" + name, {
        type: "file",
        blob: new Blob([bytes as BlobPart], { type: "application/octet-stream" }),
        mime: "application/octet-stream",
        size: bytes.length,
        origName: name,
      }).catch((e: unknown) => console.warn("[tic80] cart write failed:", e));
      return bootInner();
    });
    if (!booted || isClosed()) return;
    const inst = getInstance();
    if (!inst) return;

    // Wait for the interactive console prompt (keystrokes typed during the boot
    // animation fall into the void), then load + run.
    await inst.consoleReady;
    if (isClosed() || getInstance() !== inst) return;
    await new Promise((r) => setTimeout(r, 400));
    if (isClosed() || getInstance() !== inst) return;
    typeCommand("load " + name + "\nrun\n");
  }

  // Tear the wasm down (no-op when not running). Writes are already live in the
  // VFS, so there's nothing to flush.
  function teardownInner(): void {
    try {
      // shutdownEngine releases the emulator slot internally (see engine.ts).
      shutdownEngine();
    } catch (e) {
      console.warn("[tic80] teardown failed:", e);
    }
  }

  return {
    // Public entry points queue behind whatever lifecycle step is already in
    // flight; the `*Inner` bodies are the unqueued ones the queue composes.
    boot: () => serialize(bootInner),
    openFile,
    teardown() {
      return promiseFrom(() => {
        // Cancel immediately. serialize() would wait for bootInner's
        // `await bootEngine()`, which is exactly the kill-during-ready race.
        closed = true;
        bootGeneration++;
        shutdownEngine();
        releaseSlot("tic80");
        // Do not enqueue teardownInner() — that is a second module-global
        // shutdownEngine() after the current bootInner finishes, and it would
        // kill a newer TIC-80 driver that acquired the slot in the meantime.
      });
    },
  };
}

// TIC-80's console balks at spaces/odd characters in filenames — keep
// letters/digits/_/- and the .tic extension.
function ticName(name: string): string {
  const stem = name.replace(/\.tic$/i, "");
  const clean = stem.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "cart";
  return clean + ".tic";
}
