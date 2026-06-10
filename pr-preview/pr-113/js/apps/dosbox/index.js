// DOSBox — DOSBox (MS-DOS emulator) compiled to wasm via js-dos 6.22,
// vendored under vendor/dosbox/. Single cb-window. Launched from the Start
// menu it boots to a bare C:\> prompt; opened on a DOS program (.exe/.com/
// .bat) or a .zip archive (via file-opener.js → openFile) it (re)boots a
// fresh C: with that file mounted and runs it.
//
// DOSBox's wasm is single-instance and can't hot-reload, so "open a file"
// means tearing down any live session and booting fresh — the same window,
// a fresh emulator. engine.js owns the wasm; this module owns the window
// lifecycle, the (re)boot routing, and the boot/error overlay.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { readBlob } from "../../vfs/index.js";

export function create() {
  function win() {
    return getSingletonWindow("dosbox");
  }

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  // Mount (or return the cached) window without booting the emulator —
  // boot is kicked off explicitly by show()/openFile via bootInto.
  function ensureWindow() {
    return mountWindow({
      app: "dosbox",
      title: "DOSBox",
      singleton: true,
      // 640×400 canvas + 1px borders + 20px titlebar → snug content fit.
      width: 642,
      height: 422,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/dosbox/template.html", "tpl-dosbox"),
      setup: wireUp,
    });
  }

  function wireUp(w, root) {
    // SDL2 pulls keys off the focused canvas; any pointer activity inside
    // the window (titlebar, padding) would steal focus, so re-grab it.
    // Query the canvas live each time — openFile swaps it on reboot.
    const refocus = () => {
      const c = root.querySelector(".dosbox-canvas");
      if (c && c.isConnected && root.activeElement !== c) {
        c.focus({ preventScroll: true });
      }
    };
    w.addEventListener("pointerdown", refocus, true);
    w.addEventListener("focusin", refocus, true);
  }

  // (Re)boot the emulator in the window, optionally loading a program.
  // Tears down any live session first (the wasm can't be reused in place),
  // swapping in a fresh canvas to drop SDL's old input listeners.
  /** @param {import("./engine.js").DosProgram | null} program @param {string=} label */
  async function bootInto(program, label) {
    const w = await ensureWindow();
    showWindowGroup(w);
    const root = w.$root;
    const stage = root.querySelector(".dosbox-stage");
    let canvas = root.querySelector(".dosbox-canvas");
    if (!stage || !canvas) return;

    const engine = await import("./engine.js");
    if (engine.getInstance()) {
      engine.shutdownEngine();
      const fresh = canvas.cloneNode(false);
      canvas.replaceWith(fresh);
      canvas = fresh;
    }
    stage.setAttribute("data-state", "idle");

    try {
      await engine.bootEngine({ canvas, program });
      stage.setAttribute("data-state", "ready");
      w.setTitle?.(label ? "DOSBox — " + label : "DOSBox");
      queueMicrotask(() => canvas.focus({ preventScroll: true }));
    } catch (err) {
      console.warn("[dosbox] boot failed:", err);
      stage.setAttribute("data-state", "error");
      const errEl = root.querySelector('.dosbox-overlay[data-when="error"]');
      const msg = root.querySelector(".dosbox-errmsg");
      if (errEl) errEl.hidden = false;
      if (msg) msg.textContent = "DOSBox failed to start: " + (err?.message || err);
    } finally {
      if (program && "zipUrl" in program) URL.revokeObjectURL(program.zipUrl);
    }
  }

  async function show() {
    const w = await ensureWindow();
    showWindowGroup(w);
    const { getInstance } = await import("./engine.js");
    if (getInstance()) {
      // Already running — just focus the canvas.
      const c = w.$root?.querySelector(".dosbox-canvas");
      queueMicrotask(() => c?.focus?.({ preventScroll: true }));
      return;
    }
    await bootInto(null);
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  // File-opener entry point. file-opener.js auto-routes .exe/.com/.bat
  // here; .zip is also handled (extracted onto C: and left at the prompt,
  // since we don't guess which program inside to launch) but is not the
  // default action for every zip — it's reserved for a future "Open With"
  // secondary handler. A single executable is written to C: and run.
  async function openFile(entry) {
    if (!entry?.path) return;
    const display = entry.origName || entry.name || "PROGRAM";
    const ext = display.slice(display.lastIndexOf(".")).toLowerCase();

    let blob;
    try {
      blob = await readBlob(entry.path);
    } catch (err) {
      console.warn("[dosbox] read failed:", err);
      await bootInto(null);
      return;
    }

    if (ext === ".zip") {
      const zipUrl = URL.createObjectURL(blob);
      await bootInto({ zipUrl }, display);
      return;
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const name = toDosName(display);
    await bootInto({ bytes, name, run: name }, display);
  }

  async function onQuit() {
    try {
      const { shutdownEngine } = await import("./engine.js");
      shutdownEngine();
    } catch (e) {
      console.warn("[dosbox] quit teardown failed:", e);
    }
  }

  return { show, hide, isVisible, openFile, onQuit };
}

// Coerce a filename to a DOS 8.3, uppercase, ASCII name. DOSBox's FAT
// emulation rejects long/odd names; keep the extension, truncate the stem.
function toDosName(name) {
  const dot = name.lastIndexOf(".");
  let stem = (dot > 0 ? name.slice(0, dot) : name).toUpperCase();
  let ext = (dot > 0 ? name.slice(dot + 1) : "").toUpperCase();
  const clean = (s) => s.replace(/[^A-Z0-9_]/g, "").slice(0, 8);
  stem = clean(stem) || "PROGRAM";
  ext = ext.replace(/[^A-Z0-9_]/g, "").slice(0, 3);
  return ext ? stem + "." + ext : stem;
}
