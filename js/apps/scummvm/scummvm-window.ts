// scummvm-window.ts — the driver for ScummVM. The toolkit view (view.ts)
// builds the black stage host and hands it here via `.hostEl()`; this file
// owns the canvas + loading/error overlays and the boot/resize/teardown
// lifecycle, driven entirely through `sdk/platform/engine-host.ts`'s
// `EngineHost` (canvas creation/attrs, the getElementById shim, the
// "external" (user-resizable) sizing + snug-fit choreography via
// `fitToCanvas`, the refocus guard, title routing, and teardown). Same
// `.hostEl()` seam as DOOM / Cam / ClassiCube / DOSBox.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Builds its own stage/canvas/placeholder markup with
// native DOM construction (never `wrapUnknown`) — mounting the
// built stage into the opaque `.hostEl()` handout goes through `Host.mount`.
// engine.ts (the worker boot/teardown state machine, also DOM-free now) is
// imported for its real types; scummvm-worker.ts / games.ts stay classic/
// program modules (the worker + bundled-game seeding).
//
// engine.ts hands the canvas to the worker as an OffscreenCanvas
// (`EngineHost.transferToWorker()`); ScummVM (running in the worker) drives
// its backing-store resolution, and the result displays here scaled to the
// canvas's CSS box — "external" sizing. See
// .claude/rules/sdl-emscripten.md § external sizing.

import { isMobile } from "../../mobile.ts";
import { alertDialog } from "../../dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.ts";
import { type Host, adoptElementWhenRooted } from "../../../sdk/platform/dom.ts";
import { createEngineHost } from "../../../sdk/platform/engine-host.ts";

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
yore-body { padding: 0; }
.svm-stage {
  position: relative; overflow: hidden; background: #000;
  width: 640px; height: 480px;
  display: flex; align-items: center; justify-content: center;
}
.svm-canvas { display: block; image-rendering: pixelated; background: #000; outline: 0; }
.svm-stage .svm-placeholder { display: none; }
.svm-stage:not([data-mode="ready"]) .svm-canvas { visibility: hidden; }
.svm-stage[data-mode="empty"]   .svm-placeholder[data-state="empty"]   { display: flex; }
.svm-stage[data-mode="loading"] .svm-placeholder[data-state="loading"] { display: flex; }
.svm-stage[data-mode="error"]   .svm-placeholder[data-state="error"]   { display: flex; }
.svm-placeholder {
  position: absolute; inset: 0; flex-direction: column;
  align-items: center; justify-content: center; gap: 6px; text-align: center; padding: 24px;
  background: radial-gradient(ellipse at center, rgb(28 48 80 / 0.5), rgb(0 0 0 / 0.85) 65%), #00050a;
  color: #eee; font-family: 'VT323', monospace;
}
.svm-title {
  font-family: 'Workbench', monospace; font-size: 40px; letter-spacing: 0.14em;
  color: #e8a33d; text-shadow: 0 2px 0 rgb(0 0 0 / 0.7);
}
.svm-line { font-size: 16px; opacity: 0.85; }
.svm-hint { opacity: 0.5; font-size: 14px; margin-top: 10px; }
.svm-placeholder code {
  font-family: 'Geist Mono', monospace; font-size: 12px; padding: 1px 4px;
  background: rgb(255 255 255 / 0.08); border-radius: 2px;
}
.svm-progress { width: 280px; }
.svm-progress-label { min-height: 20px; }`;

export interface ScummvmDriver {
  /** Start-menu launch / re-show: boot (or focus) the engine. */
  boot(): Promise<boolean>;
  teardown(): void;
}

export function createScummvmDriver(hostEl: Host): ScummvmDriver {
  const stage = document.createElement("div");
  stage.classList.add("svm-stage");
  stage.dataset["mode"] = "loading";
  adoptElementWhenRooted(stage, STAGE_CSS);

  // Engine host: owns the <canvas> element, its specialHTMLTargets/
  // getElementById wiring, the resize/snug-fit choreography, the refocus
  // guard, title routing, and the full teardown choreography. "external"
  // sizing: ScummVM's worker-rendered content stretches to fit the canvas's
  // CSS box (SDL never sees the main thread's real `resize` — it renders
  // inside the worker against a fake `self.window`), so `fitToCanvas` keeps
  // the stage + yore-window snug around it in both directions (see the
  // sdl-emscripten rules doc's external-sizing section).
  const host = createEngineHost({
    canvasId: "scummvm-canvas",
    sizing: "external",
    attach: stage,
    size: { width: 640, height: 480 },
    tabIndex: -1,
    // The original stage markup carried oncontextmenu="event.preventDefault()"
    // — without it, right-click over the engine canvas pops the browser menu.
    contextMenu: "suppress",
    fitToCanvas: {
      minWidth: 320,
      minHeight: 200,
      windowBorder: { width: 2, height: 22 }, // 1px borders / 20px titlebar + borders
      resizeWindow: !isMobile(),
      readyGate: () => stage.dataset["mode"] === "ready",
    },
  });
  host.canvasEl().classList.add("svm-canvas");

  // Placeholder (empty state)
  const placeholderEmpty = document.createElement("div");
  placeholderEmpty.classList.add("svm-placeholder");
  placeholderEmpty.dataset["state"] = "empty";
  const titleEmpty = document.createElement("div");
  titleEmpty.classList.add("svm-title");
  titleEmpty.textContent = "ScummVM";
  const lineEmpty = document.createElement("div");
  lineEmpty.classList.add("svm-line");
  lineEmpty.textContent = "Engine artifacts not vendored.";
  const hintEmpty = document.createElement("div");
  hintEmpty.classList.add("svm-line");
  hintEmpty.classList.add("svm-hint");
  const codeEmpty = document.createElement("code");
  codeEmpty.textContent = "vendor/scummvm/README.md";
  hintEmpty.textContent = "See ";
  hintEmpty.append(codeEmpty);
  placeholderEmpty.append(titleEmpty);
  placeholderEmpty.append(lineEmpty);
  placeholderEmpty.append(hintEmpty);
  stage.append(placeholderEmpty);

  // Placeholder (loading state)
  const placeholderLoading = document.createElement("div");
  placeholderLoading.classList.add("svm-placeholder");
  placeholderLoading.dataset["state"] = "loading";
  const titleLoading = document.createElement("div");
  titleLoading.classList.add("svm-title");
  titleLoading.textContent = "ScummVM";
  const progressLabel = document.createElement("div");
  progressLabel.classList.add("svm-line");
  progressLabel.classList.add("svm-progress-label");
  progressLabel.textContent = "Loading…";
  const progressBar = document.createElement("progress");
  progressBar.classList.add("svm-progress");
  progressBar.setAttribute("max", "100");
  progressBar.value = 0;
  const hintLoading = document.createElement("div");
  hintLoading.classList.add("svm-line");
  hintLoading.classList.add("svm-hint");
  hintLoading.textContent = "Freeware games distributed with ScummVM";
  placeholderLoading.append(titleLoading);
  placeholderLoading.append(progressLabel);
  placeholderLoading.append(progressBar);
  placeholderLoading.append(hintLoading);
  stage.append(placeholderLoading);

  // Placeholder (error state)
  const placeholderError = document.createElement("div");
  placeholderError.classList.add("svm-placeholder");
  placeholderError.dataset["state"] = "error";
  const titleError = document.createElement("div");
  titleError.classList.add("svm-title");
  titleError.textContent = "ScummVM";
  const lineError = document.createElement("div");
  lineError.classList.add("svm-line");
  lineError.textContent = "Failed to start — see console.";
  placeholderError.append(titleError);
  placeholderError.append(lineError);
  stage.append(placeholderError);

  hostEl.mount(stage);

  let bootStarted = false;

  // Returns true once an engine is running (freshly booted or already up),
  // false if boot bailed — the caller uses this to keep or release the slot.
  // Owns the emulator slot: only one classic-script SDL engine
  // (DOOM/ScummVM/TIC-80) can run at a time since they share emscripten's
  // window globals. Claim it SYNCHRONOUSLY here (before any await).
  async function boot(): Promise<boolean> {
    if (bootStarted) return true;

    let acquired = false;
    try {
      acquireSlot("scummvm", "ScummVM");
      acquired = true;
    } catch (e) {
      if (e instanceof EngineBusyError) {
        await alertDialog(`Only one emulator can run at a time. Quit ${e.holderLabel} first.`, {
          title: "Can't start ScummVM",
          parent: null, // centered screen modal, not a sheet on the running emulator
        });
        return false;
      }
      throw e;
    }

    bootStarted = true;
    // Hold the slot only while an engine is actually running; release it on any
    // bail-out. A live engine is released later by onQuit → shutdownEngine.
    let running = false;
    try {
      // Vendor probe — show the "not vendored" placeholder instead of a cryptic
      // fetch error if the artifacts are missing.
      let probe: Response | null;
      try {
        probe = await fetch("vendor/scummvm/scummvm.wasm", { method: "HEAD" });
      } catch {
        probe = null;
      }
      if (!probe?.ok) {
        stage.dataset["mode"] = "empty";
        bootStarted = false;
        return false;
      }

      // The OffscreenCanvas is worker-owned; the CSS size is purely the
      // on-screen display size (resizing the yore-window rescales it).
      host.setCssSize(640, 480);

      stage.dataset["mode"] = "loading";
      try {
        const engine = await import("./engine.ts");
        await engine.bootEngine({
          host,
          onProgress: ({ label: text, received, total }) => {
            progressLabel.textContent = text;
            if (total) progressBar.value = Math.min(100, Math.round((received / total) * 100));
          },
        });
        stage.dataset["mode"] = "ready";
        queueMicrotask(() => host.focus());
        running = true;
        return true;
      } catch (e) {
        console.warn("[scummvm] boot failed:", e);
        stage.dataset["mode"] = "error";
        bootStarted = false;
        return false;
      }
    } finally {
      if (acquired && !running) releaseSlot("scummvm");
    }
  }

  function teardown(): void {
    // shutdownEngine releases the emulator slot internally (see engine.ts).
    import("./engine.ts")
      .then((engine) => engine.shutdownEngine())
      .catch((e: unknown) => console.warn("[scummvm] quit teardown failed:", e));
    bootStarted = false;
  }

  return { boot, teardown };
}
