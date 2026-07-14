// scummvm-window.ts — the DOM-owning driver for ScummVM. The toolkit view
// (view.ts) builds the black stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the emscripten <canvas>, the
// loading/error overlays, and the boot + external-sizing (user-resizable
// window) lifecycle — lives here. Same seam as dosbox/dosbox-window.ts. DOM-typed
// driver: checked with the real `dom` lib by tsconfig.drivers.json (whose
// `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` element arrives as `unknown` and is cast once. engine.js / scummvm-worker.js / games.js stay `.js`
// modules (the wasm host + worker + bundled-game seeding).
//
// engine.js transfers the canvas to the worker as an OffscreenCanvas; ScummVM
// (running in the worker) drives its backing-store resolution, and the result
// displays here scaled to the canvas's CSS box. So the CSS size is the on-screen
// display size — resizing the cb-window just rescales it (SDL's resolution is
// owned in the worker). See .claude/rules/sdl-emscripten.md § external sizing.

import { isMobile } from "../../mobile.js";
import { alertDialog } from "../../dialog.js";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";

// The classic template.html stage, verbatim (SDL/emscripten looks the canvas up
// by id; keep it stable).
const STAGE_HTML = `
  <div class="svm-stage" data-mode="loading">
    <canvas class="svm-canvas" id="scummvm-canvas" width="640" height="480"
            tabindex="-1" oncontextmenu="event.preventDefault()"></canvas>
    <div class="svm-placeholder" data-state="empty">
      <div class="svm-title">ScummVM</div>
      <div class="svm-line">Engine artifacts not vendored.</div>
      <div class="svm-line svm-hint">See <code>vendor/scummvm/README.md</code></div>
    </div>
    <div class="svm-placeholder" data-state="loading">
      <div class="svm-title">ScummVM</div>
      <div class="svm-line svm-progress-label">Loading…</div>
      <progress class="svm-progress" max="100" value="0"></progress>
      <div class="svm-line svm-hint">Freeware games distributed with ScummVM</div>
    </div>
    <div class="svm-placeholder" data-state="error">
      <div class="svm-title">ScummVM</div>
      <div class="svm-line">Failed to start — see console.</div>
    </div>
  </div>`;

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
cb-body { padding: 0; }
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

const styledRoots = new WeakSet<Node>();
function ensureStyles(host: HTMLElement): void {
  const root = host.getRootNode() as ShadowRoot | Document | null;
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface ScummvmDriver {
  /** Start-menu launch / re-show: boot (or focus) the engine. */
  boot(): Promise<boolean>;
  teardown(): void;
}

export function createScummvmDriver(hostEl: unknown): ScummvmDriver {
  const host = hostEl as HTMLElement;
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  // The owning cb-window (found via the shadow host) — used for the
  // user-resize (cb-window-geom-changed) coupling below.
  const canvasRoot = host.getRootNode() as ShadowRoot | null;
  const win = ((canvasRoot?.host || host) as HTMLElement).closest<HTMLElement>(WINDOW_SEL);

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
      const stage = host.querySelector<HTMLElement>(".svm-stage");
      const canvas = host.querySelector<HTMLCanvasElement>(".svm-canvas");
      if (!stage || !canvas) {
        bootStarted = false;
        return false;
      }

      // Vendor probe — show the "not vendored" placeholder instead of a cryptic
      // fetch error if the artifacts are missing.
      let probe: Response | null;
      try {
        probe = await fetch("vendor/scummvm/scummvm.wasm", { method: "HEAD" });
      } catch {
        probe = null;
      }
      if (!probe?.ok) {
        stage.setAttribute("data-mode", "empty");
        bootStarted = false;
        return false;
      }

      // The OffscreenCanvas is worker-owned; the CSS size is purely the
      // on-screen display size (resizing the cb-window rescales it).
      canvas.style.width = "640px";
      canvas.style.height = "480px";

      stage.setAttribute("data-mode", "loading");
      const label = stage.querySelector<HTMLElement>(".svm-progress-label");
      const bar = stage.querySelector<HTMLProgressElement>(".svm-progress");
      try {
        const engine = await import("./engine.js");
        // engine.js's un-JSDoc'd `{ canvas = null, onProgress = null } = {}`
        // destructure infers null-only fields — widen at the seam.
        const bootEngine = engine.bootEngine as unknown as (opts: {
          canvas: HTMLCanvasElement;
          onProgress: (p: { label: string; received: number; total: number }) => void;
        }) => Promise<unknown>;
        await bootEngine({
          canvas,
          onProgress: ({ label: text, received, total }) => {
            if (label) label.textContent = text;
            if (bar && total) bar.value = Math.min(100, Math.round((received / total) * 100));
          },
        });
        stage.setAttribute("data-mode", "ready");
        // Track the engine-driven display box; keep the cb-window snug around
        // it. Skip while fullscreened (the canvas overlays the page).
        const ro = new ResizeObserver(() => {
          if (document.fullscreenElement) return;
          const cw = canvas.offsetWidth;
          const ch = canvas.offsetHeight;
          if (cw < 320 || ch < 200) return;
          stage.style.width = cw + "px";
          stage.style.height = ch + "px";
          if (win && !isMobile()) {
            win.style.width = cw + 2 + "px"; // 1px borders
            win.style.height = ch + 22 + "px"; // 20px titlebar + borders
          }
        });
        ro.observe(canvas);
        // User resize (end of drag) → rescale the displayed canvas to the new
        // body size. ScummVM's worker-rendered content stretches to fit.
        win?.addEventListener("cb-window-geom-changed", () => {
          if (!win || stage.getAttribute("data-mode") !== "ready") return;
          const cw = win.offsetWidth - 2; // 1px borders
          const ch = win.offsetHeight - 22; // 20px titlebar + borders
          if (cw < 320 || ch < 200) return;
          stage.style.width = cw + "px";
          stage.style.height = ch + "px";
          canvas.style.width = cw + "px";
          canvas.style.height = ch + "px";
        });
        queueMicrotask(() => canvas.focus({ preventScroll: true }));
        running = true;
        return true;
      } catch (e) {
        console.warn("[scummvm] boot failed:", e);
        stage.setAttribute("data-mode", "error");
        bootStarted = false;
        return false;
      }
    } finally {
      if (acquired && !running) releaseSlot("scummvm");
    }
  }

  function teardown(): void {
    // shutdownEngine releases the emulator slot internally (see engine.js).
    import("./engine.js")
      .then((engine) => engine.shutdownEngine())
      .catch((e) => console.warn("[scummvm] quit teardown failed:", e));
    bootStarted = false;
  }

  return { boot, teardown };
}
