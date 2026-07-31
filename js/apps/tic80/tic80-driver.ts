// tic80-driver.ts — the DOM-owning driver for TIC-80. The toolkit view
// (view.ts) builds the letterboxed stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the emscripten <canvas>, the boot/error
// overlays, the SDL canvas refocus, the audio playback, input forwarding, and
// sizing — lives here. Same seam as dosbox/dosbox-window.ts: a typed `.ts`
// driver reached from index.ts. DOM-typed: checked with the real `dom` lib by
// tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — the `.hostEl()` element arrives as `unknown` and is cast
// once. engine.ts is the DOM-free worker coordinator; tic80-worker.ts is the
// classic worker that runs the engine + mounts VFSFS.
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
import { WINDOW_SEL } from "../../window-manager/window-el.ts";
import {
  bootEngine,
  shutdownEngine,
  getInstance,
  typeCommand,
  type EngineInstance,
} from "./engine.ts";

// The VFS folder that IS TIC-80's filesystem, and the hidden folder its engine
// config is diverted to (must exist before boot so config writes have a parent).
const TIC_DIR = "/Home/TIC-80";
const LIBRARY_DIR = "/Home/Library/TIC-80";

// Bundled cartridges (vendor/tic80/carts/ — see SOURCE.md there for the
// per-cart license/provenance table). Copied into /Home/TIC-80 only when that
// folder doesn't exist yet.
const BUNDLED_CARTS = ["8_bit_panda.tic", "wolf_80.tic", "grow_quickly.tic", "nibiruman.tic"];

// The classic template.html stage, verbatim (SDL/emscripten looks the canvas up
// via specialHTMLTargets; keep the id stable).
const STAGE_HTML = `
  <div class="tic80-stage" data-state="idle">
    <canvas class="tic80-canvas" id="tic80-canvas" width="240" height="136"
            tabindex="-1" oncontextmenu="event.preventDefault()"></canvas>
    <div class="tic80-overlay" data-when="idle">
      <span class="px-icon px-cartridge tic80-bigicon"></span>
      <p class="tic80-msg">Booting TIC-80…</p>
    </div>
    <div class="tic80-overlay" data-when="error" hidden>
      <span class="px-icon px-info-box tic80-bigicon"></span>
      <p class="tic80-msg tic80-errmsg">TIC-80 failed to start.</p>
    </div>
  </div>`;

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

const FRAME_W = 256;
const FRAME_H = 144;

const styledRoots = new WeakSet<Node>();
function ensureStyles(host: HTMLElement): void {
  const root = host.getRootNode() as ShadowRoot | Document | null;
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface Tic80Driver {
  /** Start-menu launch / re-show: boot (or focus) the runtime. */
  boot(): Promise<unknown>;
  /** file-opener entry point (.tic cartridge) — reboot + load + run. */
  openFile(entry: unknown): Promise<void>;
  teardown(): Promise<void>;
}

export function createTic80Driver(hostEl: unknown): Tic80Driver {
  const host = hostEl as HTMLElement;
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  // SDL pulls keys off the focused canvas; pointer activity on the chrome would
  // steal focus, so re-grab it. Query the canvas live each time. Attach once to
  // the yore-window (found via the shadow host), matching the classic setup().
  const canvasRoot = host.getRootNode() as ShadowRoot | null;
  const win = ((canvasRoot?.host || host) as HTMLElement).closest<HTMLElement>(WINDOW_SEL);
  if (win) {
    const refocus = () => {
      const c = host.querySelector<HTMLCanvasElement>(".tic80-canvas");
      if (c && c.isConnected && canvasRoot?.activeElement !== c) {
        c.focus({ preventScroll: true });
      }
    };
    win.addEventListener("pointerdown", refocus, true);
    win.addEventListener("focusin", refocus, true);
  }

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

  // Boot the runtime into the window (no-op focus when already running).
  // Returns the engine instance once running, null if boot bailed. Owns the
  // emulator slot: only one classic-script SDL engine (DOOM/ScummVM/TIC-80) can
  // run at a time since they share emscripten's window globals.
  async function boot(): Promise<EngineInstance | null> {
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
        return null;
      }
      throw e;
    }

    // Hold the slot only while an engine is actually running; release it on any
    // bail-out. A live engine is released later by onQuit → teardown.
    let running = false;
    try {
      if (getInstance()) {
        const c = host.querySelector<HTMLCanvasElement>(".tic80-canvas");
        queueMicrotask(() => c?.focus({ preventScroll: true }));
        running = true;
        return getInstance();
      }

      const stage = host.querySelector<HTMLElement>(".tic80-stage");
      const canvas = host.querySelector<HTMLCanvasElement>(".tic80-canvas");
      if (!stage || !canvas) return null;
      stage.setAttribute("data-state", "idle");

      // Ensure both VFS folders exist before boot: the carts folder (seeded
      // with bundled carts on first launch) and the hidden config folder (so
      // TIC-80's first config write under it has a parent). The guest reads
      // both live via the VFSFS mount — no seed-into-FS step.
      await ensureTicDir();
      await ensureVfsDir(LIBRARY_DIR).catch(() => {});

      try {
        // Set up audio playback callback for the engine
        let audioCtx: AudioContext | null = null;
        let nextAudioTime = 0;
        const playAudio = (sampleRate: number, channels: unknown[]): void => {
          if (!audioCtx) {
            const Ctx =
              window.AudioContext ||
              (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            audioCtx = new Ctx();
          }
          if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
          const typedChannels = channels as Float32Array<ArrayBuffer>[];
          const frames = typedChannels[0]?.length || 0;
          if (!frames) return;
          const buf = audioCtx.createBuffer(typedChannels.length, frames, sampleRate);
          for (let c = 0; c < typedChannels.length; c++) buf.copyToChannel(typedChannels[c], c);
          const src = audioCtx.createBufferSource();
          src.buffer = buf;
          src.connect(audioCtx.destination);
          const now = audioCtx.currentTime;
          if (nextAudioTime < now + 0.02) nextAudioTime = now + 0.06;
          if (nextAudioTime > now + 0.5) return;
          src.start(nextAudioTime);
          nextAudioTime += frames / sampleRate;
        };

        // Transfer canvas to OffscreenCanvas for the worker
        const offscreen = canvas.transferControlToOffscreen();

        // Boot the engine with the offscreen canvas
        const inst = await bootEngine({ canvas: offscreen, playAudio });
        stage.setAttribute("data-state", "ready");
        queueMicrotask(() => canvas.focus({ preventScroll: true }));
        running = true;

        // Set up input forwarding to the worker
        const buttons = [false, false, false];
        const buttonsMask = () =>
          (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
        const frac = (ev: MouseEvent) => {
          const r = canvas.getBoundingClientRect();
          return { fx: (ev.clientX - r.left) / r.width, fy: (ev.clientY - r.top) / r.height };
        };
        const sendMouse = (kind: string, ev: MouseEvent, button?: number) => {
          inst.worker.postMessage({
            type: "input",
            ev: "mouse",
            kind,
            fx: frac(ev).fx,
            fy: frac(ev).fy,
            button: button ?? 0,
            buttons: buttonsMask(),
            ctrl: ev.ctrlKey,
            shift: ev.shiftKey,
            alt: ev.altKey,
            meta: ev.metaKey,
          });
        };
        const onMove = (ev: MouseEvent) => sendMouse("mousemove", ev);
        const onDown = (ev: MouseEvent) => {
          canvas.focus?.();
          if (ev.button < 3) buttons[ev.button] = true;
          sendMouse("mousedown", ev, ev.button);
        };
        const onUp = (ev: MouseEvent) => {
          if (ev.button < 3) buttons[ev.button] = false;
          sendMouse("mouseup", ev, ev.button);
        };
        const onWheel = (ev: WheelEvent) => {
          ev.preventDefault();
          const { fx, fy } = frac(ev);
          inst.worker.postMessage({
            type: "input",
            ev: "mouse",
            kind: "wheel",
            fx,
            fy,
            deltaY: ev.deltaY,
          });
        };
        canvas.addEventListener("mousemove", onMove);
        canvas.addEventListener("mousedown", onDown);
        window.addEventListener("mouseup", onUp);
        canvas.addEventListener("wheel", onWheel, { passive: false });
        canvas.addEventListener("contextmenu", (e) => e.preventDefault());
        inst._cleanups.push(() => {
          canvas.removeEventListener("mousemove", onMove);
          canvas.removeEventListener("mousedown", onDown);
          window.removeEventListener("mouseup", onUp);
          canvas.removeEventListener("wheel", onWheel);
        });

        const canvasRoot = canvas.getRootNode() as ShadowRoot | Document;
        const hasFocus = () => canvas.isConnected && canvasRoot.activeElement === canvas;
        const sendKey = (kind: string, ev: KeyboardEvent) => {
          if (!hasFocus()) return;
          ev.preventDefault();
          inst.worker.postMessage({
            type: "input",
            ev: "key",
            kind,
            key: ev.key,
            code: ev.code,
            keyCode: ev.keyCode,
            charCode: 0,
            location: ev.location,
            repeat: ev.repeat,
            ctrl: ev.ctrlKey,
            shift: ev.shiftKey,
            alt: ev.altKey,
            meta: ev.metaKey,
          });
        };
        const onKeyDown = (ev: KeyboardEvent) => sendKey("keydown", ev);
        const onKeyUp = (ev: KeyboardEvent) => sendKey("keyup", ev);
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);
        inst._cleanups.push(() => {
          window.removeEventListener("keydown", onKeyDown, true);
          window.removeEventListener("keyup", onKeyUp, true);
        });

        // Sizing: the canvas always displays at TIC-80's 16:9 frame, aspect-fitted
        // inside the stage (which letterboxes). The OffscreenCanvas backing is
        // worker-owned (TIC-80 drives it); here we only size the CSS box. No SDL
        // resize dispatch — SDL isn't on this thread to hear it; CSS scaling of the
        // worker-rendered frame is nearest-neighbor on chunky pixels, which is fine.
        const fitBox = () => {
          if (!stage || !canvas.isConnected) return;
          const s = Math.min(stage.clientWidth / FRAME_W, stage.clientHeight / FRAME_H);
          if (s <= 0) return;
          canvas.style.setProperty("width", Math.round(FRAME_W * s) + "px", "important");
          canvas.style.setProperty("height", Math.round(FRAME_H * s) + "px", "important");
        };
        fitBox();
        const ro = new ResizeObserver(fitBox);
        if (stage) ro.observe(stage);
        inst._cleanups.push(() => {
          try {
            ro.disconnect();
          } catch {
            /* ignore */
          }
        });

        return inst;
      } catch (err) {
        console.warn("[tic80] boot failed:", err);
        stage.setAttribute("data-state", "error");
        const errEl = host.querySelector<HTMLElement>('.tic80-overlay[data-when="error"]');
        const msg = host.querySelector<HTMLElement>(".tic80-errmsg");
        if (errEl) errEl.hidden = false;
        if (msg)
          msg.textContent =
            "TIC-80 failed to start: " +
            String((err as { message?: unknown } | null)?.message || err);
        return null;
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

    if (getInstance()) await teardown();
    // Write the cart into the carts folder — it's the live guest FS, so the
    // console sees it immediately (no bridge, no seed).
    await write(TIC_DIR + "/" + name, {
      type: "file",
      blob: new Blob([bytes as BlobPart], { type: "application/octet-stream" }),
      mime: "application/octet-stream",
      size: bytes.length,
      origName: name,
    }).catch((e) => console.warn("[tic80] cart write failed:", e));

    const inst = await boot();
    if (!inst) return;

    // Wait for the interactive console prompt (keystrokes typed during the boot
    // animation fall into the void), then load + run.
    await inst.consoleReady;
    await new Promise((r) => setTimeout(r, 400));
    typeCommand("load " + name + "\nrun\n");
  }

  // Tear the wasm down (no-op when not running). Writes are already live in the
  // VFS, so there's nothing to flush.
  async function teardown(): Promise<void> {
    try {
      // shutdownEngine releases the emulator slot internally (see engine.ts).
      shutdownEngine();
    } catch (e) {
      console.warn("[tic80] teardown failed:", e);
    }
  }

  return { boot, openFile, teardown };
}

// TIC-80's console balks at spaces/odd characters in filenames — keep
// letters/digits/_/- and the .tic extension.
function ticName(name: string): string {
  const stem = name.replace(/\.tic$/i, "");
  const clean = stem.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "cart";
  return clean + ".tic";
}
