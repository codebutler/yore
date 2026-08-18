// scummvm-window.ts — the driver for ScummVM. The toolkit view (view.ts)
// builds the black stage host and hands it here as a Box; this file
// owns the canvas + loading/error overlays and the boot/resize/teardown
// lifecycle, driven entirely through `sdk/platform/engine-host.ts`'s
// `EngineHost` (canvas creation/attrs, the getElementById shim, the
// "external" (user-resizable) sizing + snug-fit choreography via
// `fitToCanvas`, the refocus guard, title routing, and teardown).
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage and placeholders are direct Widget composition.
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
import { Box, InlineCode, Progress, Span } from "../../../sdk/gui/toolkit.ts";
import { createEngineHost } from "../../../sdk/platform/engine-host.ts";

export interface ScummvmDriver {
  /** Start-menu launch / re-show: boot (or focus) the engine. */
  boot(): Promise<boolean>;
  teardown(): void;
}

export function createScummvmDriver(container: Box): ScummvmDriver {
  const stage = new Box()
    .relative()
    .clip()
    .bg("#000")
    .w(640)
    .h(480)
    .flexRow()
    .items("center")
    .justify("center");
  const stageElement = stage.__deprecated_el;

  const placeholderBackground =
    "radial-gradient(ellipse at center, rgb(28 48 80 / 0.5), rgb(0 0 0 / 0.85) 65%), #00050a";
  const placeholderEmpty = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .align("center")
    .p(24)
    .bg(placeholderBackground)
    .color("#eee")
    .font("'VT323', monospace")
    .display("none")
    .children([
      new Span("ScummVM")
        .font("'Workbench', monospace")
        .size(40)
        .letterSpacing(0.14)
        .color("#e8a33d")
        .textShadow("0 2px 0 rgb(0 0 0 / 0.7)"),
      new Span("Engine artifacts not vendored.").size(16).opacity(0.85),
      new Box()
        .mT(10)
        .size(14)
        .opacity(0.5)
        .children([
          new Span("See "),
          new InlineCode("vendor/scummvm/README.md")
            .font("'Geist Mono', monospace")
            .size(12)
            .padY(1)
            .padX(4)
            .bg("rgb(255 255 255 / 0.08)")
            .rounded(2),
        ]),
    ]);
  const progressLabel = new Span("Loading…").size(16).opacity(0.85).minH(20);
  const progressBar = new Progress().w(280).value(0);
  const placeholderLoading = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .align("center")
    .p(24)
    .bg(placeholderBackground)
    .color("#eee")
    .font("'VT323', monospace")
    .children([
      new Span("ScummVM")
        .font("'Workbench', monospace")
        .size(40)
        .letterSpacing(0.14)
        .color("#e8a33d")
        .textShadow("0 2px 0 rgb(0 0 0 / 0.7)"),
      progressLabel,
      progressBar,
      new Span("Freeware games distributed with ScummVM").mT(10).size(14).opacity(0.5),
    ]);
  const placeholderError = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .align("center")
    .p(24)
    .bg(placeholderBackground)
    .color("#eee")
    .font("'VT323', monospace")
    .display("none")
    .children([
      new Span("ScummVM")
        .font("'Workbench', monospace")
        .size(40)
        .letterSpacing(0.14)
        .color("#e8a33d")
        .textShadow("0 2px 0 rgb(0 0 0 / 0.7)"),
      new Span("Failed to start — see console.").size(16).opacity(0.85),
    ]);
  stage.children([placeholderEmpty, placeholderLoading, placeholderError]);
  container.child(stage);
  let mode: "empty" | "loading" | "ready" | "error" = "loading";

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
    attach: stageElement,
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
      readyGate: () => mode === "ready",
    },
  });
  const canvas = host.canvasEl();
  canvas.style.display = "block";
  canvas.style.imageRendering = "pixelated";
  canvas.style.background = "#000";
  canvas.style.outline = "0";
  canvas.style.visibility = "hidden";

  function setMode(next: typeof mode): void {
    mode = next;
    placeholderEmpty.display(next === "empty" ? "flex" : "none");
    placeholderLoading.display(next === "loading" ? "flex" : "none");
    placeholderError.display(next === "error" ? "flex" : "none");
    canvas.style.visibility = next === "ready" ? "visible" : "hidden";
  }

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
        setMode("empty");
        bootStarted = false;
        return false;
      }

      // The OffscreenCanvas is worker-owned; the CSS size is purely the
      // on-screen display size (resizing the yore-window rescales it).
      host.setCssSize(640, 480);

      setMode("loading");
      try {
        const engine = await import("./engine.ts");
        await engine.bootEngine({
          host,
          onProgress: ({ label: text, received, total }) => {
            progressLabel.text(text);
            if (total) progressBar.value(Math.min(100, Math.round((received / total) * 100)));
          },
        });
        setMode("ready");
        queueMicrotask(() => host.focus());
        running = true;
        return true;
      } catch (e) {
        console.warn("[scummvm] boot failed:", e);
        setMode("error");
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
