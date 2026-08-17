// dosbox-window.ts — the driver for DOSBox. The toolkit view (view.ts) builds
// the black stage host and hands it here via `.hostEl()`; this file owns the
// boot/error overlays and the boot/reboot lifecycle. The irreducibly-DOM
// half — the `<canvas>` element, its focus/refocus-guard wiring, and (for a
// glue-managed engine) the teardown choreography — lives in
// `sdk/platform/engine-host.ts` (`EngineHost`), which this file drives
// through its typed, DOM-free surface only. The actual emulator lives
// OFF-thread: engine.ts spawns the worker, transfers the canvas via
// `EngineHost.takeOffscreen()`, and runs the sync-VFS servicer; this driver
// just owns the window chrome + boot/reboot. It imports engine.ts's real
// `DosProgram` type.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. It builds its own stage/overlay markup with
// native DOM construction — mounting the built stage into the
// opaque `.hostEl()` handout goes through `Host.mount`. Same posture as
// `js/apps/doom/doom-window.ts`.
//
// Launched from the Start menu it mounts a persistent C: drive that is a LIVE
// VFSFS view of /Home/Library/DOS: the emulator runs in a worker and its guest
// FS syscalls are serviced synchronously against YoreFS over a SharedArrayBuffer
// (js/apps/dosbox/engine.ts), so writes stream straight through — no bulk copy,
// no two-way mirror. Opened on a DOS program it instead boots a transient C: with
// just that file mounted — no write-through. DOSBox's wasm is single-instance, so
// any (re)boot tears down the live session and spawns a fresh worker + a fresh
// EngineHost/canvas in the same window (the old OffscreenCanvas transfer can't
// be reused, so a rebooted host always gets a brand-new canvas element).

import { readBlob } from "../../vfs/index.ts";
import { type Host, adoptElementWhenRooted } from "../../../sdk/platform/dom.ts";
import { createEngineHost, type EngineHost } from "../../../sdk/platform/engine-host.ts";
import type { DosProgram as BootProgram } from "./engine.ts";

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
yore-body { padding: 0; }
.dosbox-stage {
  position: relative; overflow: hidden; width: 100%; height: 100%;
  background: #000; display: flex; align-items: center; justify-content: center;
}
.dosbox-canvas {
  display: block; width: 100% !important; height: 100% !important;
  image-rendering: pixelated; image-rendering: crisp-edges; background: #000; outline: 0;
}
.dosbox-stage[data-state="ready"] .dosbox-overlay { display: none; }
.dosbox-stage:not([data-state="ready"]) .dosbox-canvas { visibility: hidden; }
.dosbox-overlay {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; text-align: center;
  padding: 24px;
  background: radial-gradient(ellipse at center, rgb(0 40 0 / 0.35), rgb(0 0 0 / 0.9) 70%), #000;
  color: #cfe8cf; font-family: 'VT323', monospace;
}
.dosbox-overlay[hidden] { display: none; }
.dosbox-stage:not([data-state="idle"]) .dosbox-overlay[data-when="idle"] { display: none; }
.dosbox-bigicon { width: 44px; height: 44px; opacity: 0.85; }
.dosbox-msg { margin: 0; font-size: 18px; letter-spacing: 0.04em; }
.dosbox-errmsg { color: #e8a; }`;

export interface DosboxDriver {
  /** Start-menu launch / re-show: boot (or focus) the persistent C: drive. */
  showDefault(): Promise<void>;
  /** file-opener entry point (.exe/.com/.bat/.zip) — transient boot. */
  openFile(entry: unknown): Promise<void>;
  teardown(): Promise<void>;
}

export function createDosboxDriver(
  hostEl: Host,
  chrome: { setTitle(t: string): void },
): DosboxDriver {
  // Build the stage structure. STAGE_CSS is adopted onto the stage box
  // itself (adoptWhenRooted retries until it lands in a real root — the
  // stage isn't mounted yet at this point).
  const stage = document.createElement("div");
  stage.classList.add("dosbox-stage");
  stage.dataset["state"] = "idle";
  adoptElementWhenRooted(stage, STAGE_CSS);

  const idleOverlay = document.createElement("div");
  idleOverlay.classList.add("dosbox-overlay");
  idleOverlay.dataset["when"] = "idle";
  const idleIcon = document.createElement("span");
  idleIcon.classList.add("px-icon");
  idleIcon.classList.add("px-computer");
  idleIcon.classList.add("dosbox-bigicon");
  const idleMsg = document.createElement("p");
  idleMsg.classList.add("dosbox-msg");
  idleMsg.textContent = "Booting DOSBox…";
  idleOverlay.append(idleIcon);
  idleOverlay.append(idleMsg);
  stage.append(idleOverlay);

  const errorOverlay = document.createElement("div");
  errorOverlay.classList.add("dosbox-overlay");
  errorOverlay.dataset["when"] = "error";
  errorOverlay.hidden = true;
  const errorIcon = document.createElement("span");
  errorIcon.classList.add("px-icon");
  errorIcon.classList.add("px-info-box");
  errorIcon.classList.add("dosbox-bigicon");
  const errorMsg = document.createElement("p");
  errorMsg.classList.add("dosbox-msg");
  errorMsg.classList.add("dosbox-errmsg");
  errorMsg.textContent = "DOSBox failed to start.";
  errorOverlay.append(errorIcon);
  errorOverlay.append(errorMsg);
  stage.append(errorOverlay);

  hostEl.mount(stage);

  // The live EngineHost/canvas for the current boot — reassigned on every
  // (re)boot, since DOSBox's wasm can't be re-instantiated in place and a
  // transferred canvas can't be transferred a second time.
  let engineHost: EngineHost | null = null;
  // SDL pulls keys off the focused canvas; any pointer activity elsewhere in
  // the window (titlebar, padding) would steal focus, so the guard re-grabs
  // it. Driver-lifetime, exactly as classically: installed as soon as the
  // canvas exists (so it also covers a boot that fails) and disposed before a
  // reboot drops that canvas — the guard's listeners sit on the WINDOW frame,
  // so removing the canvas does not detach them.
  let disposeRefocus: (() => void) | null = null;

  // (Re)boot the emulator in the window. With no `program`, C:\ is the live
  // VFS-backed persistent drive; with one, a transient in-memory C: holds just
  // that file/zip. A reboot spawns a fresh worker + a fresh EngineHost/canvas
  // (the old OffscreenCanvas transfer can't be reused).
  async function bootInto({
    program = null,
    label,
  }: { program?: BootProgram | null; label?: string } = {}): Promise<void> {
    const engine = await import("./engine.ts");
    if (engine.getInstance()) {
      engine.shutdownEngine();
    }
    if (engineHost) {
      disposeRefocus?.();
      disposeRefocus = null;
      engineHost.canvasEl().remove();
      engineHost = null;
    }
    stage.dataset["state"] = "idle";
    errorOverlay.hidden = true;

    try {
      // EngineHost owns the <canvas> element + its focus/refocus-guard
      // wiring. DOSBox never calls its glue-managed `boot()` (there is no
      // emscripten Module here), so the refocus guard is installed here (the
      // moment the canvas exists, so a failed boot is covered too) and
      // engine.ts pulls the initial focus once the worker is up.
      const host = createEngineHost({
        canvasId: "dosbox-canvas",
        sizing: "attr-driven",
        attach: stage,
        size: { width: 640, height: 400 },
        tabIndex: -1,
        contextMenu: "suppress",
      });
      host.canvasEl().classList.add("dosbox-canvas");
      engineHost = host;
      disposeRefocus = host.installRefocusGuard();

      await engine.bootEngine({
        host,
        program,
        onTitle: (t: string) => chrome.setTitle("DOSBox — " + t),
      });
      stage.dataset["state"] = "ready";
      chrome.setTitle(label ? "DOSBox — " + label : "DOSBox");
      host.focus();
    } catch (err) {
      console.warn("[dosbox] boot failed:", err);
      stage.dataset["state"] = "error";
      errorOverlay.hidden = false;
      errorMsg.textContent =
        "DOSBox failed to start: " + String((err as { message?: unknown } | null)?.message || err);
    }
  }

  async function showDefault(): Promise<void> {
    const { getInstance } = await import("./engine.ts");
    const inst = getInstance();
    if (inst) {
      // Already running — just focus the canvas (don't disturb the session).
      queueMicrotask(() => inst.canvasEl.focus());
      return;
    }
    await bootInto(); // persistent /Home/Library/DOS mount
  }

  async function openFile(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path?: string; origName?: string; name?: string } | null;
    if (!entry?.path) return;
    const display = entry.origName || entry.name || "PROGRAM";
    const ext = display.slice(display.lastIndexOf(".")).toLowerCase();

    let blob: Blob;
    try {
      blob = await readBlob(entry.path);
    } catch (err) {
      console.warn("[dosbox] read failed:", err);
      await bootInto(); // fall back to the persistent drive
      return;
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (ext === ".zip") {
      await bootInto({ program: { zipBytes: bytes }, label: display });
      return;
    }
    await bootInto({
      program: { bytes, name: toDosName(display), run: toDosName(display) },
      label: display,
    });
  }

  async function teardown(): Promise<void> {
    const engine = await import("./engine.ts").catch(() => null);
    try {
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[dosbox] quit teardown failed:", e);
    }
  }

  return { showDefault, openFile, teardown };
}

// Coerce a filename to a DOS 8.3, uppercase, ASCII name. DOSBox's FAT emulation
// rejects long/odd names; keep the extension, truncate the stem.
function toDosName(name: string): string {
  const dot = name.lastIndexOf(".");
  let stem = (dot > 0 ? name.slice(0, dot) : name).toUpperCase();
  let ext = (dot > 0 ? name.slice(dot + 1) : "").toUpperCase();
  const clean = (s: string) => s.replace(/[^A-Z0-9_]/g, "").slice(0, 8);
  stem = clean(stem) || "PROGRAM";
  ext = ext.replace(/[^A-Z0-9_]/g, "").slice(0, 3);
  return ext ? stem + "." + ext : stem;
}
