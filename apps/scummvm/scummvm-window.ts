import { calculatedLength, percent, px } from "../../sdk/gui/toolkit.ts";
// scummvm-window.ts — the retained driver for ScummVM. The toolkit view
// (view.ts) builds the black stage host and hands it here as a Box; this file
// owns the Canvas + loading/error overlays and the boot/teardown lifecycle.
// The retained renderer owns canvas realization, focus/refocus, input routing,
// and the OffscreenCanvas handoff. The stage and canvas fill the resizable
// window body, preserving ScummVM's external CSS sizing without a DOM host.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage and placeholders are direct Widget composition.
// engine.ts (the worker boot/teardown state machine, also DOM-free now) is
// imported for its real types; scummvm-worker.ts / games.ts stay classic/
// program modules (the worker + bundled-game seeding).
//
// engine.ts hands the retained canvas to the worker as an OffscreenCanvas;
// ScummVM (running in the worker) drives
// its backing-store resolution, and the result displays here scaled to the
// canvas's CSS box — "external" sizing.

import { getProc } from "../../sdk/system/apps.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import {
  acquireSlot,
  releaseSlot,
  EngineBusyError,
  isBootCancelled,
} from "../../sdk/lib/emscripten.ts";
import { bootEngine, shutdownEngine } from "./engine.ts";
import {
  Box,
  Canvas,
  Progress,
  hexColor as hex,
  rgbColor as rgb,
  type Window,
  Text,
} from "../../sdk/gui/toolkit.ts";

export interface ScummvmDriver {
  /** Start-menu launch / re-show: boot (or focus) the engine. */
  boot(): Promise<boolean>;
  teardown(): void;
}

export function createScummvmDriver(container: Box, window: Window): ScummvmDriver {
  let engineCanvas: Canvas | null = null;
  const stage = new Box()
    .relative()
    .clip()
    .background(hex("#000"))
    .wFull()
    // The frame's bottom edge occupies the final body pixel. The former
    // fitToCanvas path subtracted the 22 px chrome from the 502 px frame,
    // yielding the same 640×480 stage inside a 640×481 body.
    .h(calculatedLength(percent(100), "subtract", px(1)))
    .flexRow()
    .items("center")
    .justify("center");

  const decoratePlaceholder = (placeholder: Box): Box =>
    placeholder
      .background(hex("#00050a"))
      .radialGradient("ellipse", 50, 50, [
        { color: rgb(28, 48, 80, 0.5) },
        { color: rgb(0, 0, 0, 0.85), position: 65 },
      ]);
  const readmeHint = new Box().mT(10).size(14).opacity(0.5).child(new Text("See ").style("inline"));
  readmeHint.child(
    new Text("vendor/scummvm/README.md")
      .style("code")
      .size(12)
      .padY(1)
      .padX(4)
      .background(rgb(255, 255, 255, 0.08))
      .rounded(2),
  );
  const placeholderEmpty = decoratePlaceholder(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .align("center")
    .p(24)
    .foreground(hex("#eee"))
    .font("'VT323', monospace")
    .display("none")
    .children([
      new Text("ScummVM")
        .style("inline")
        .workbenchFont()
        .size(40)
        .letterSpacing(0.14)
        .foreground(hex("#e8a33d"))
        .textShadow(rgb(0, 0, 0, 0.7), 0, 2, 0),
      new Text("Engine artifacts not vendored.").style("inline").size(16).opacity(0.85),
      readmeHint,
    ]);
  const progressLabel = new Text("Loading…").style("inline").size(16).opacity(0.85).minH(20);
  const progressBar = new Progress().w(280).value(0);
  const placeholderLoading = decoratePlaceholder(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .align("center")
    .p(24)
    .foreground(hex("#eee"))
    .font("'VT323', monospace")
    .child(
      new Text("ScummVM")
        .style("inline")
        .workbenchFont()
        .size(40)
        .letterSpacing(0.14)
        .foreground(hex("#e8a33d"))
        .textShadow(rgb(0, 0, 0, 0.7), 0, 2, 0),
    )
    .child(progressLabel);
  placeholderLoading.child(progressBar);
  placeholderLoading.child(
    new Text("Freeware games distributed with ScummVM")
      .style("inline")
      .mT(10)
      .size(14)
      .opacity(0.5),
  );
  const placeholderError = decoratePlaceholder(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .align("center")
    .p(24)
    .foreground(hex("#eee"))
    .font("'VT323', monospace")
    .display("none")
    .children([
      new Text("ScummVM")
        .style("inline")
        .workbenchFont()
        .size(40)
        .letterSpacing(0.14)
        .foreground(hex("#e8a33d"))
        .textShadow(rgb(0, 0, 0, 0.7), 0, 2, 0),
      new Text("Failed to start — see console.").style("inline").size(16).opacity(0.85),
    ]);
  stage.children([placeholderEmpty, placeholderLoading, placeholderError]);
  container.child(stage);
  let mode: "empty" | "loading" | "ready" | "error" = "loading";

  function setMode(next: typeof mode): void {
    mode = next;
    placeholderEmpty.display(next === "empty" ? "flex" : "none");
    placeholderLoading.display(next === "loading" ? "flex" : "none");
    placeholderError.display(next === "error" ? "flex" : "none");
    engineCanvas?.opacity(next === "ready" ? 1 : 0);
  }

  let bootStarted = false;
  let bootGeneration = 0;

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
          // Goes with the app when it is killed or quit.
          signal: getProc("scummvm").signal,
        });
        return false;
      }
      throw e;
    }

    bootStarted = true;
    const generation = bootGeneration;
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
      if (generation !== bootGeneration) return false;
      if (!probe?.ok) {
        setMode("empty");
        bootStarted = false;
        return false;
      }

      setMode("loading");
      try {
        // Rendering control can only be transferred once, so every boot gets
        // a fresh retained Canvas. CSS size follows the stage; ScummVM owns the
        // worker-side backing store.
        if (engineCanvas) {
          stage.remove(engineCanvas);
          engineCanvas.dispose();
        }
        const canvas = new Canvas()
          // The engine framebuffer has no alpha (measured: min alpha 255).
          .opaque()
          .fill()
          .display("block")
          .tabIndex(-1)
          .capturesInput()
          .keepFocused()
          .pixelated()
          .background(hex("#000"))
          .noOutline()
          .opacity(0)
          .onRightClick(() => {});
        engineCanvas = canvas;
        stage.child(canvas);
        if (generation !== bootGeneration) return false;

        await bootEngine({
          host: canvas,
          onTitle: (title) => window.title(title),
          onProgress: ({ label: text, received, total }) => {
            progressLabel.text(text);
            if (total) progressBar.value(Math.min(100, Math.round((received / total) * 100)));
          },
        });
        setMode("ready");
        queueMicrotask(() => canvas.focus());
        running = true;
        return true;
      } catch (e) {
        if (isBootCancelled(e)) {
          bootStarted = false;
          return false;
        }
        console.warn("[scummvm] boot failed:", e);
        setMode("error");
        bootStarted = false;
        return false;
      }
    } finally {
      if (acquired && !running && generation === bootGeneration) releaseSlot("scummvm");
    }
  }

  function teardown(): void {
    bootGeneration++;
    bootStarted = false;
    // Cancel and free immediately. A deferred import().finally(release)
    // can run after a replacement ScummVM re-acquires the same slot id
    // and would drop that new claim (same race TIC-80 already closed).
    try {
      void shutdownEngine();
    } catch (e) {
      console.warn("[scummvm] quit teardown failed:", e);
    }
    releaseSlot("scummvm");
  }

  return { boot, teardown };
}
