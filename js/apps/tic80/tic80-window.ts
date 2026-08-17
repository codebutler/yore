// tic80-window.ts — the driver for TIC-80. The toolkit view (view.ts) builds
// the letterboxed stage host and hands it here via `.hostEl()`; this file owns
// the boot/error overlays, the cart-folder seeding, and the boot/reboot
// lifecycle. The irreducibly-DOM half — the `<canvas>` element, its focus /
// refocus-guard wiring, and the OffscreenCanvas handoff — lives in
// `sdk/platform/engine-host.ts` (`EngineHost`), which this file drives through
// its typed, DOM-free surface only. Boot / openFile's reboot / teardown are
// serialized onto one lifecycle queue here — see `serialize` below for why the
// engine-level guard alone can't hold that line. The emulator itself runs
// OFF-thread:
// engine.ts spawns the worker, transfers the canvas via
// `EngineHost.takeOffscreen()`, forwards input, plays the worker's PCM, and
// runs the sync-VFS servicer. Same `.hostEl()` seam as DOSBox / ScummVM.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. It builds its own stage/overlay markup with
// native DOM construction (never `wrapUnknown`) — mounting the
// built stage into the opaque `.hostEl()` handout goes through `Host.mount`.
//
// The console's filesystem IS the VFS folder /Home/TIC-80, live: TIC-80's
// persist dir is a VFSFS mount serviced by engine.ts (#660), so `dir` lists the
// folder directly and every in-console save writes straight through — no seed,
// no snapshot mirror. On first launch ever the bundled cartridges are copied
// into /Home/TIC-80 (Filer deletes then stick). Engine config is diverted to a
// hidden /Home/Library/TIC-80 by the servicer's path routing.

import { write, readBlob } from "../../vfs/index.ts";
import { readVfsTree, ensureVfsDir } from "../../wasm-fs/index.ts";
import { alertDialog } from "../../dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.ts";
import {
  type Dispose,
  type Host,
  adoptElementWhenRooted,
  observeElementSize,
} from "../../../sdk/platform/dom.ts";
import { createEngineHost, type EngineHost } from "../../../sdk/platform/engine-host.ts";
import { bootEngine, shutdownEngine, getInstance, typeCommand } from "./engine.ts";

// The VFS folder that IS TIC-80's filesystem, and the hidden folder its engine
// config is diverted to (must exist before boot so config writes have a parent).
const TIC_DIR = "/Home/TIC-80";
const LIBRARY_DIR = "/Home/Library/TIC-80";

// Bundled cartridges (vendor/tic80/carts/ — see SOURCE.md there for the
// per-cart license/provenance table). Copied into /Home/TIC-80 only when that
// folder doesn't exist yet.
const BUNDLED_CARTS = ["8_bit_panda.tic", "wolf_80.tic", "grow_quickly.tic", "nibiruman.tic"];

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
yore-body { padding: 0; }
.tic80-stage {
  position: relative; overflow: hidden; width: 100%; height: 100%;
  background: #1a1c2c; display: flex; align-items: center; justify-content: center;
}
.tic80-canvas {
  display: block; width: 100%; height: 100%;
  image-rendering: pixelated; image-rendering: crisp-edges; background: #1a1c2c; outline: 0;
}
.tic80-stage[data-state="ready"] .tic80-overlay { display: none; }
.tic80-stage:not([data-state="ready"]) .tic80-canvas { visibility: hidden; }
.tic80-overlay {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; text-align: center;
  padding: 24px; background: #1a1c2c; color: #94b0c2;
}
.tic80-overlay[hidden] { display: none; }
.tic80-stage:not([data-state="idle"]) .tic80-overlay[data-when="idle"] { display: none; }
.tic80-bigicon { width: 44px; height: 44px; opacity: 0.85; }
.tic80-msg { margin: 0; font-size: 18px; letter-spacing: 0.04em; }
.tic80-errmsg { color: #b13e53; }`;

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

export function createTic80Driver(hostEl: Host): Tic80Driver {
  const stage = document.createElement("div");
  stage.classList.add("tic80-stage");
  stage.dataset["state"] = "idle";
  adoptElementWhenRooted(stage, STAGE_CSS);

  const idleOverlay = document.createElement("div");
  idleOverlay.classList.add("tic80-overlay");
  idleOverlay.dataset["when"] = "idle";
  const idleIcon = document.createElement("span");
  idleIcon.classList.add("px-icon");
  idleIcon.classList.add("px-cartridge");
  idleIcon.classList.add("tic80-bigicon");
  const idleMsg = document.createElement("p");
  idleMsg.classList.add("tic80-msg");
  idleMsg.textContent = "Booting TIC-80…";
  idleOverlay.append(idleIcon);
  idleOverlay.append(idleMsg);
  stage.append(idleOverlay);

  const errorOverlay = document.createElement("div");
  errorOverlay.classList.add("tic80-overlay");
  errorOverlay.dataset["when"] = "error";
  errorOverlay.hidden = true;
  const errorIcon = document.createElement("span");
  errorIcon.classList.add("px-icon");
  errorIcon.classList.add("px-info-box");
  errorIcon.classList.add("tic80-bigicon");
  const errorMsg = document.createElement("p");
  errorMsg.classList.add("tic80-msg");
  errorMsg.classList.add("tic80-errmsg");
  errorMsg.textContent = "TIC-80 failed to start.";
  errorOverlay.append(errorIcon);
  errorOverlay.append(errorMsg);
  stage.append(errorOverlay);

  hostEl.mount(stage);

  // The live EngineHost/canvas for the current boot — rebuilt on every (re)boot,
  // since a transferred canvas can't be transferred a second time (openFile
  // reboots the runtime in the same window).
  let engineHost: EngineHost | null = null;
  // SDL pulls keys off the focused canvas; any pointer activity elsewhere in the
  // window (titlebar, padding) would steal focus, so the guard re-grabs it. Its
  // listeners sit on the WINDOW frame, so dropping the canvas doesn't detach
  // them — dispose explicitly before a reboot.
  let disposeRefocus: Dispose | null = null;

  // Sizing: the canvas always displays at TIC-80's 16:9 frame, aspect-fitted
  // inside the stage (which letterboxes). The OffscreenCanvas backing store is
  // worker-owned (TIC-80 drives it); here we only size the CSS box. No SDL
  // resize dispatch — SDL isn't on this thread to hear it, which is also what
  // sidesteps the prebuilt glue's dpr>1 external-resize bug (see
  // .claude/rules/sdl-emscripten.md § "Old prebuilt glues can't external-size").
  // CSS scaling of the worker-rendered frame is nearest-neighbor on chunky
  // pixels, which is fine.
  function fitBox(): void {
    const host = engineHost;
    if (!host) return;
    const s = Math.min(stage.clientWidth / FRAME_W, stage.clientHeight / FRAME_H);
    if (s <= 0) return;
    host.setCssSize(Math.round(FRAME_W * s), Math.round(FRAME_H * s));
  }
  observeElementSize(stage, fitBox);

  // First launch ever: create /Home/TIC-80 and copy the bundled carts in. A
  // folder that already HAS carts is left as the user keeps it. (Gate on actual
  // contents, not stat — stat resolves truthy for a not-yet-created dir.)
  async function ensureTicDir(): Promise<void> {
    const existing = await readVfsTree(TIC_DIR).catch(() => []);
    if (existing.length) return;
    await ensureVfsDir(TIC_DIR);
    for (const name of BUNDLED_CARTS) {
      try {
        const res = await fetch("vendor/tic80/carts/" + name);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const blob = await res.blob();
        await write(TIC_DIR + "/" + name, {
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
    let acquired = false;
    try {
      acquireSlot("tic80", "TIC-80");
      acquired = true;
    } catch (e) {
      if (e instanceof EngineBusyError) {
        await alertDialog(`Only one emulator can run at a time. Quit ${e.holderLabel} first.`, {
          title: "Can't start TIC-80",
          parent: null, // centered screen modal, not a sheet on the running emulator
        });
        return false;
      }
      throw e;
    }

    // Hold the slot only while an engine is actually running; release it on any
    // bail-out. A live engine is released later by onQuit → teardown.
    let running = false;
    try {
      const live = getInstance();
      if (live) {
        queueMicrotask(() => live.host.focus());
        running = true;
        return true;
      }

      stage.dataset["state"] = "idle";
      errorOverlay.hidden = true;

      // Ensure both VFS folders exist before boot: the carts folder (seeded
      // with bundled carts on first launch) and the hidden config folder (so
      // TIC-80's first config write under it has a parent). The guest reads
      // both live via the VFSFS mount — no seed-into-FS step.
      await ensureTicDir();
      await ensureVfsDir(LIBRARY_DIR).catch(() => {});

      try {
        // A fresh EngineHost (and therefore a fresh <canvas>) per boot: the
        // previous one's rendering control was transferred offscreen and can
        // never be handed out again.
        if (engineHost) {
          disposeRefocus?.();
          disposeRefocus = null;
          engineHost.canvasEl().remove();
          engineHost = null;
        }
        const host = createEngineHost({
          canvasId: "tic80-canvas",
          // The worker owns the backing store from the transfer onward (SDL
          // runs there); nothing on this thread re-probes or re-dispatches a
          // size, so the host installs no resize wiring at all.
          sizing: "attr-driven",
          attach: stage,
          size: { width: 240, height: 136 },
          tabIndex: -1,
          // The original stage markup carried oncontextmenu="event.preventDefault()"
          // — without it, right-click over the engine canvas pops the browser menu.
          contextMenu: "suppress",
        });
        host.canvasEl().classList.add("tic80-canvas");
        engineHost = host;
        disposeRefocus = host.installRefocusGuard();
        fitBox();

        await bootEngine({ host });
        stage.dataset["state"] = "ready";
        running = true;
        return true;
      } catch (err) {
        console.warn("[tic80] boot failed:", err);
        stage.dataset["state"] = "error";
        errorOverlay.hidden = false;
        errorMsg.textContent =
          "TIC-80 failed to start: " +
          String((err as { message?: unknown } | null)?.message || err);
        return false;
      }
    } finally {
      if (acquired && !running) releaseSlot("tic80");
    }
  }

  // file-opener entry point for .tic cartridges. The cart is written into
  // TIC-80's filesystem (under its plain name) and loaded+run via synthesized
  // console input. A running session is rebooted first — a running game would
  // swallow the keystrokes (same reboot semantics as DOSBox's openFile).
  async function openFile(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path?: string; origName?: string; name?: string } | null;
    if (!entry?.path) return;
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
    const booted = await serialize(async () => {
      if (getInstance()) teardownInner();
      // Write the cart into the carts folder — it's the live guest FS, so the
      // console sees it immediately (no bridge, no seed).
      await write(TIC_DIR + "/" + name, {
        type: "file",
        blob: new Blob([bytes as BlobPart], { type: "application/octet-stream" }),
        mime: "application/octet-stream",
        size: bytes.length,
        origName: name,
      }).catch((e) => console.warn("[tic80] cart write failed:", e));
      return bootInner();
    });
    if (!booted) return;
    const inst = getInstance();
    if (!inst) return;

    // Wait for the interactive console prompt (keystrokes typed during the boot
    // animation fall into the void), then load + run.
    await inst.consoleReady;
    await new Promise((r) => setTimeout(r, 400));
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
    teardown: () =>
      serialize(async () => {
        teardownInner();
      }),
  };
}

// TIC-80's console balks at spaces/odd characters in filenames — keep
// letters/digits/_/- and the .tic extension.
function ticName(name: string): string {
  const stem = name.replace(/\.tic$/i, "");
  const clean = stem.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "cart";
  return clean + ".tic";
}
