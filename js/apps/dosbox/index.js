// DOSBox — DOSBox (MS-DOS emulator) compiled to wasm via js-dos 6.22,
// vendored under vendor/dosbox/. Single cb-window.
//
// Launched from the Start menu it mounts a persistent C: drive backed by
// the VFS folder /Home/Library/DOS: that folder's contents are seeded onto
// C: at boot, and every file DOS writes/deletes/renames is mirrored back to
// the folder in real time (event-driven write-through via the emscripten
// FS.trackingDelegate — see engine.js). Drop a game folder into
// /Home/Library/DOS via Filer and it's just there; saves persist.
//
// The mirror is two-way live and is the shared js/wasm-fs service
// (createVfsMirror — hoisted from this app's original bespoke
// implementation, #201): while a persistent session runs, a vfs.subscribe
// on /Home/Library/DOS pushes external (Filer-side) changes into the live
// C: drive too, so files dropped/renamed/deleted in Filer appear in DOS
// without a reboot. Echoes are suppressed in both directions. See
// docs/dosbox-fs.md for why this stays a mirror rather than a true
// synchronous VFS passthrough driver (#115).
//
// Opened on a DOS program (.exe/.com/.bat) via file-opener.js it instead
// (re)boots a *transient* C: with just that file mounted and runs it —
// no write-through, so one-off programs don't pollute the persistent drive.
//
// DOSBox's wasm is single-instance and can't hot-reload, so any (re)boot
// tears down the live session and starts fresh in the same window
// (swapping in a clean canvas to drop SDL's old input listeners).

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { readBlob } from "../../vfs/index.js";
import { readVfsTree, createVfsMirror } from "../../wasm-fs/index.js";

// The VFS folder that backs the persistent C: drive.
const DOS_DIR = "/Home/Library/DOS";

export function create() {
  // Write-through state for the persistent mount. `persistent` gates
  // mirroring so a transient single-file boot never touches DOS_DIR.
  let persistent = false;
  let mirror = null; // js/wasm-fs createVfsMirror for the current session

  // The engine's fs bridge only exists once a boot completes; the
  // mirror is created before boot (so no early write is missed), so
  // hand it a late-bound delegate. Pre-boot flushes just see nulls.
  const bridgeRef = { current: null };
  const lazyBridge = {
    readFile: (rel) => bridgeRef.current?.readFile(rel) ?? null,
    writeFile: (rel, bytes) => bridgeRef.current?.writeFile(rel, bytes),
    mkdir: (rel) => bridgeRef.current?.mkdir(rel),
    removePath: (rel) => bridgeRef.current?.removePath(rel),
    dirExists: (rel) => bridgeRef.current?.dirExists(rel) ?? false,
  };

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
    // Query the canvas live each time — a reboot swaps it.
    const refocus = () => {
      const c = root.querySelector(".dosbox-canvas");
      if (c && c.isConnected && root.activeElement !== c) {
        c.focus({ preventScroll: true });
      }
    };
    w.addEventListener("pointerdown", refocus, true);
    w.addEventListener("focusin", refocus, true);
  }

  // (Re)boot the emulator in the window. Exactly one of `program` (transient
  // single-file/zip) or `mount` (persistent folder) is meaningful.
  /** @param {{ program?: any, mount?: any, label?: string }} opts */
  async function bootInto({ program = null, mount = null, label } = {}) {
    const w = await ensureWindow();
    showWindowGroup(w);
    const root = w.$root;
    const stage = root.querySelector(".dosbox-stage");
    let canvas = root.querySelector(".dosbox-canvas");
    if (!stage || !canvas) return;

    const engine = await import("./engine.js");
    // Flush the outgoing session's pending writes + unhook inbound
    // before the FS it reads from is torn down.
    if (mirror) {
      await mirror.dispose();
      mirror = null;
    }
    if (engine.getInstance()) {
      engine.shutdownEngine();
      const fresh = canvas.cloneNode(false);
      canvas.replaceWith(fresh);
      canvas = fresh;
    }
    bridgeRef.current = null;
    persistent = !!mount;
    if (persistent) {
      mirror = createVfsMirror({
        vfsDir: DOS_DIR,
        bridge: lazyBridge,
        isLive: () => persistent && !!engine.getInstance(),
        rescan: () => engine.rescanDrive(),
      });
    }
    stage.setAttribute("data-state", "idle");

    try {
      await engine.bootEngine({ canvas, program, mount });
      bridgeRef.current = engine.getInstance()?.bridge ?? null;
      if (persistent) mirror?.install();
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
      // Already running — just focus the canvas (don't disturb the session).
      const c = w.$root?.querySelector(".dosbox-canvas");
      queueMicrotask(() => c?.focus?.({ preventScroll: true }));
      return;
    }
    await bootInto({ mount: await loadMount() });
  }

  // The persistent-mount payload: /Home/Library/DOS read recursively
  // (created on first run), with outbound changes routed to whatever
  // mirror the current boot owns.
  async function loadMount() {
    const files = await readVfsTree(DOS_DIR, { ensure: true });
    return { files, onChange: (c) => mirror?.onChange(c) };
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  // File-opener entry point. file-opener.js auto-routes .exe/.com/.bat here;
  // .zip is also handled (extracted onto C: and left at the prompt, since we
  // don't guess which program inside to launch) but isn't the default action
  // for every zip — reserved for a future "Open With" secondary handler.
  // These boots are transient: no write-through, so they don't touch the
  // persistent /Home/Library/DOS drive.
  async function openFile(entry) {
    if (!entry?.path) return;
    const display = entry.origName || entry.name || "PROGRAM";
    const ext = display.slice(display.lastIndexOf(".")).toLowerCase();

    let blob;
    try {
      blob = await readBlob(entry.path);
    } catch (err) {
      console.warn("[dosbox] read failed:", err);
      await bootInto({ mount: await loadMount() });
      return;
    }

    if (ext === ".zip") {
      const zipUrl = URL.createObjectURL(blob);
      await bootInto({ program: { zipUrl }, label: display });
      return;
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const name = toDosName(display);
    await bootInto({ program: { bytes, name, run: name }, label: display });
  }

  async function onQuit() {
    const engine = await import("./engine.js").catch(() => null);
    // Flush pending writes while the FS is still alive, then tear down.
    if (mirror) {
      await mirror.dispose().catch((e) => console.warn("[dosbox] quit flush failed:", e));
      mirror = null;
    }
    try {
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[dosbox] quit teardown failed:", e);
    }
    bridgeRef.current = null;
    persistent = false;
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
