// ClassiCube — the open-source Minecraft Classic engine (classicube.net),
// compiled to WebAssembly and vendored under vendor/classicube/. Single
// cb-window that boots into ClassiCube's launcher; Singleplayer generates a
// voxel world you can build in. Worlds + settings persist to IndexedDB inside
// the engine (CCFS), so there's no VFS mirror here — unlike DOSBox/TIC-80,
// ClassiCube uses its own filesystem, not emscripten's MEMFS.
//
// engine.js owns the wasm + canvas binding and the emscripten globals. This
// module owns the window lifecycle and the exclusive emulator slot (only one
// classic-glue SDL/emscripten engine — DOOM/ScummVM/TIC-80/ClassiCube — can run
// at a time; they share emscripten's window globals).

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { alertDialog } from "../../dialog.js";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.js";

export function create() {
  function win() {
    return getSingletonWindow("classicube");
  }

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  function ensureWindow() {
    return mountWindow({
      app: "classicube",
      title: "ClassiCube",
      singleton: true,
      width: 860,
      height: 560,
      minWidth: 420,
      minHeight: 320,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/classicube/template.html", "tpl-classicube"),
      setup(w, root) {
        // SDL pulls keys off the focused canvas; pointer activity on the chrome
        // would steal focus, so re-grab it.
        const refocus = () => {
          const c = root.querySelector(".cc-canvas");
          if (c && c.isConnected && root.activeElement !== c) {
            c.focus({ preventScroll: true });
          }
        };
        w.addEventListener("pointerdown", refocus, true);
        w.addEventListener("focusin", refocus, true);
      },
    });
  }

  // Boot the runtime into the window (no-op when already running). Owns the
  // emulator slot; claims it SYNCHRONOUSLY here (before any await) so two
  // near-simultaneous launches can't both boot an engine on the shared globals.
  async function boot() {
    let acquired = false;
    try {
      acquireSlot("classicube", "ClassiCube");
      acquired = true;
    } catch (e) {
      if (e instanceof EngineBusyError) {
        await alertDialog(`Only one game engine can run at a time. Quit ${e.holderLabel} first.`, {
          title: "Can't start ClassiCube",
          parent: null, // centered screen modal, not a sheet on the running engine
        });
        return null;
      }
      throw e;
    }

    let running = false;
    try {
      const w = await ensureWindow();
      showWindowGroup(w);
      const engine = await import("./engine.js");
      if (engine.getInstance()) {
        const c = w.$root?.querySelector(".cc-canvas");
        queueMicrotask(() => c?.focus?.({ preventScroll: true }));
        running = true;
        return engine.getInstance();
      }

      const root = w.$root;
      const stage = root?.querySelector(".cc-stage");
      const canvas = root?.querySelector(".cc-canvas");
      if (!stage || !canvas) return null;
      stage.setAttribute("data-state", "idle");
      const msg = root.querySelector('.cc-overlay[data-when="idle"] .cc-msg');

      try {
        await engine.bootEngine({
          canvas,
          onStatus: (text) => {
            if (msg && text) msg.textContent = text;
          },
        });
        stage.setAttribute("data-state", "ready");
        queueMicrotask(() => canvas.focus({ preventScroll: true }));
        running = true;
        return engine.getInstance();
      } catch (err) {
        console.warn("[classicube] boot failed:", err);
        stage.setAttribute("data-state", "error");
        const errEl = root.querySelector('.cc-overlay[data-when="error"]');
        const emsg = root.querySelector(".cc-errmsg");
        if (errEl) errEl.hidden = false;
        if (emsg) emsg.textContent = "ClassiCube failed to start: " + (err?.message || err);
        return null;
      }
    } finally {
      if (acquired && !running) releaseSlot("classicube");
    }
  }

  async function show() {
    await boot();
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  async function onQuit() {
    const engine = await import("./engine.js").catch(() => null);
    try {
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[classicube] teardown failed:", e);
    }
  }

  return { show, hide, isVisible, onQuit };
}
