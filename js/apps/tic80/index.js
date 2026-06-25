// TIC-80 — the nesbox fantasy console, official Emscripten build
// vendored under vendor/tic80/. Single cb-window that boots straight
// into the TIC-80 console (type `help`; built-in code/sprite/map/SFX
// editors; Esc toggles game ↔ console).
//
// The console's filesystem is bridged to the VFS folder /Home/TIC-80:
// its contents are seeded into TIC-80's persist dir at boot (so `dir`
// lists them), every save inside TIC-80 is mirrored back out (snapshot
// diff on the post-save FS.syncfs — see engine.js), and Filer-side
// changes are pushed into the live FS while the app runs (the shared
// js/wasm-fs createVfsMirror, same as DOSBox). The VFS copy is the
// user-visible truth; TIC-80's own IDBFS persistence rides along as a
// cache. On first launch ever, the bundled cartridges from
// vendor/tic80/carts/ are copied into /Home/TIC-80 — into the VFS, not
// the FS, so deleting one in Filer makes it stay deleted.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the
// manifest's `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { write, readBlob } from "../../vfs/index.js";
import { readVfsTree, ensureVfsDir, createVfsMirror } from "../../wasm-fs/index.js";
import { alertDialog } from "../../dialog.js";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.js";

// The VFS folder bridged to TIC-80's filesystem.
const TIC_DIR = "/Home/TIC-80";

// Bundled cartridges (vendor/tic80/carts/ — see SOURCE.md there for the
// per-cart license/provenance table). Copied into /Home/TIC-80 only when
// that folder doesn't exist yet.
const BUNDLED_CARTS = ["8_bit_panda.tic", "wolf_80.tic", "grow_quickly.tic", "nibiruman.tic"];

export function create() {
  let mirror = null; // js/wasm-fs createVfsMirror for the current session

  // The engine's bridge only exists once the runtime mounts its persist
  // dir; the mirror is created before boot, so hand it a late-bound
  // delegate (same pattern as DOSBox).
  const bridgeRef = { current: null };
  const lazyBridge = {
    readFile: (rel) => bridgeRef.current?.readFile(rel) ?? null,
    writeFile: (rel, bytes) => bridgeRef.current?.writeFile(rel, bytes),
    mkdir: (rel) => bridgeRef.current?.mkdir(rel),
    removePath: (rel) => bridgeRef.current?.removePath(rel),
    dirExists: (rel) => bridgeRef.current?.dirExists(rel) ?? false,
  };

  function win() {
    return getSingletonWindow("tic80");
  }

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  function ensureWindow() {
    return mountWindow({
      app: "tic80",
      title: "TIC-80",
      singleton: true,
      // The body is locked to TIC-80's full 256×144 frame ratio
      // (aspectBody) so the picture always fills it edge to edge —
      // freeform height would letterbox or squash. Default = 3×
      // (768×432) plus the cb-window chrome (2px borders, 21px
      // titlebar). aspectBody also keeps these exact (no grid snap).
      aspectBody: "256/144",
      width: 770,
      height: 453,
      minWidth: 258,
      minHeight: 165,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/tic80/template.html", "tpl-tic80"),
      setup(w, root) {
        // SDL pulls keys off the focused canvas; pointer activity on the
        // chrome would steal focus, so re-grab it.
        const refocus = () => {
          const c = root.querySelector(".tic80-canvas");
          if (c && c.isConnected && root.activeElement !== c) {
            c.focus({ preventScroll: true });
          }
        };
        w.addEventListener("pointerdown", refocus, true);
        w.addEventListener("focusin", refocus, true);
      },
    });
  }

  // First launch ever: create /Home/TIC-80 and copy the bundled carts in.
  // A folder that already HAS carts is left exactly as the user keeps it.
  // (Gate on actual contents, not stat: stat resolves truthy for a
  // not-yet-created /Home/TIC-80, which would skip the seed forever — the
  // bundled carts never appeared on first launch.)
  async function ensureTicDir() {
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

  // Boot the runtime into the window (no-op when already running).
  // Returns the engine instance once running, null if boot bailed.
  // Owns the emulator slot: only one classic-script SDL engine
  // (DOOM/ScummVM/TIC-80) can run at a time since they share emscripten's
  // window globals. Claiming here (not in show()) covers the openFile
  // reboot path too, which calls boot() directly. (see js/emscripten-slot.js)
  async function boot() {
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

    // Hold the slot only while an engine is actually running; release it
    // on any bail-out. A live engine is released later by onQuit →
    // teardown → shutdownEngine.
    let running = false;
    try {
      const w = await ensureWindow();
      showWindowGroup(w);
      const engine = await import("./engine.js");
      if (engine.getInstance()) {
        const c = w.$root?.querySelector(".tic80-canvas");
        queueMicrotask(() => c?.focus?.({ preventScroll: true }));
        running = true;
        return engine.getInstance();
      }

      const root = w.$root;
      const stage = root.querySelector(".tic80-stage");
      const canvas = root.querySelector(".tic80-canvas");
      if (!stage || !canvas) return null;
      stage.setAttribute("data-state", "idle");

      await ensureTicDir();
      // Read the folder up front — onPersistReady is sync-ish inside the
      // runtime's first syncfs callback, so fetch the bytes beforehand.
      const seed = await readVfsTree(TIC_DIR);

      mirror?.dispose();
      mirror = createVfsMirror({
        vfsDir: TIC_DIR,
        bridge: lazyBridge,
        isLive: () => !!bridgeRef.current,
      });

      try {
        const inst = await engine.bootEngine({
          canvas,
          // IDBFS is hydrated: seed the VFS folder in (VFS is the truth —
          // overwrite differing bytes, drop mirrored files the VFS no
          // longer has), then baseline the snapshot and open the inbound
          // (Filer → FS) half of the mirror.
          onPersistReady(i) {
            bridgeRef.current = i.bridge;
            i.resetSnapshot();
            const vfsPaths = new Set(seed.map((f) => f.path));
            for (const rel of i.snapshot.keys()) {
              if (!vfsPaths.has(rel)) i.bridge.removePath(rel);
            }
            for (const f of seed) i.bridge.writeFile(f.path, f.bytes);
            mirror?.install();
          },
          onChanges(changes) {
            for (const c of changes) mirror?.onChange(c);
          },
        });
        stage.setAttribute("data-state", "ready");
        queueMicrotask(() => canvas.focus({ preventScroll: true }));
        running = true;
        return inst;
      } catch (err) {
        console.warn("[tic80] boot failed:", err);
        stage.setAttribute("data-state", "error");
        const errEl = root.querySelector('.tic80-overlay[data-when="error"]');
        const msg = root.querySelector(".tic80-errmsg");
        if (errEl) errEl.hidden = false;
        if (msg) msg.textContent = "TIC-80 failed to start: " + (err?.message || err);
        return null;
      }
    } finally {
      if (acquired && !running) releaseSlot("tic80");
    }
  }

  async function show() {
    await boot();
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  // Flush the mirror and tear the wasm down (no-ops when not running).
  async function teardown(engine) {
    if (mirror) {
      await mirror.dispose().catch((e) => console.warn("[tic80] mirror flush failed:", e));
      mirror = null;
    }
    try {
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[tic80] teardown failed:", e);
    }
    bridgeRef.current = null;
  }

  // file-opener entry point for .tic cartridges. The cart is written
  // into TIC-80's filesystem (under its plain name) and loaded+run via
  // synthesized console input. A running session is rebooted first —
  // a running game would swallow the keystrokes, and there's no API to
  // ask the console to take over (same reboot semantics as DOSBox's
  // openFile).
  async function openFile(entry) {
    if (!entry?.path) return;
    const name = ticName(entry.origName || entry.name || "cart.tic");
    let bytes;
    try {
      bytes = new Uint8Array(await (await readBlob(entry.path)).arrayBuffer());
    } catch (err) {
      console.warn("[tic80] cart read failed:", err);
      return;
    }

    const engine = await import("./engine.js");
    if (engine.getInstance()) await teardown(engine);
    const inst = await boot();
    if (!inst) return;

    // Wait for the persist dir + VFS seed AND the interactive console
    // prompt (keystrokes typed during the boot animation fall into the
    // void), write the cart where the console can see it, then type.
    // typeCommand is queue-free best-effort — a user already typing
    // would interleave, but they just asked to open this cart.
    await inst.persistReady;
    await inst.consoleReady;
    inst.bridge?.writeFile(name, bytes);
    await new Promise((r) => setTimeout(r, 400));
    engine.typeCommand("load " + name + "\nrun\n");
  }

  async function onQuit() {
    const engine = await import("./engine.js").catch(() => null);
    await teardown(engine);
  }

  return { show, hide, isVisible, openFile, onQuit };
}

// TIC-80's console balks at spaces/odd characters in filenames — keep
// letters/digits/_/- and the .tic extension.
function ticName(name) {
  const stem = name.replace(/\.tic$/i, "");
  const clean = stem.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "cart";
  return clean + ".tic";
}
