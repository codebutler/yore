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
import { readBlob, list, stat, mkdir, write, remove } from "../../vfs/index.js";

// The VFS folder that backs the persistent C: drive.
const DOS_DIR = "/Home/Library/DOS";
const FLUSH_MS = 600; // debounce for mirroring DOS writes back to the VFS

export function create() {
  // Write-through state for the persistent mount. `persistent` gates
  // mirroring so a transient single-file boot never touches DOS_DIR.
  let persistent = false;
  const pendingWrites = new Set();
  const pendingDeletes = new Set();
  let flushTimer = null;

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
    if (engine.getInstance()) {
      // Flush the outgoing session's pending writes before it's torn down.
      if (persistent) await persistCaptured(await capturePending());
      engine.shutdownEngine();
      const fresh = canvas.cloneNode(false);
      canvas.replaceWith(fresh);
      canvas = fresh;
    }
    persistent = !!mount;
    stage.setAttribute("data-state", "idle");

    try {
      await engine.bootEngine({ canvas, program, mount });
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
    const files = await loadFolder();
    await bootInto({ mount: { files, onChange: onFsChange } });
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
      const files = await loadFolder();
      await bootInto({ mount: { files, onChange: onFsChange } });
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
    // Capture pending writes while the FS is still alive, then tear down.
    const cap = persistent && engine ? await capturePending() : null;
    try {
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[dosbox] quit teardown failed:", e);
    }
    if (cap) await persistCaptured(cap);
    persistent = false;
  }

  // ── Write-through: VFS folder ⇄ C: ──────────────────────────────────

  // Read /Home/Library/DOS recursively into [{ path, bytes }] for seeding
  // onto C: at boot. Creates the folder on first run.
  async function loadFolder() {
    await ensureDir("/Home/Library");
    await ensureDir(DOS_DIR);
    const files = [];
    const walk = async (vfsPath, prefix) => {
      let entries = [];
      try {
        entries = await list(vfsPath);
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = prefix ? prefix + "/" + e.name : e.name;
        if (e.type === "folder") {
          await walk(e.path, rel);
        } else {
          try {
            const blob = await readBlob(e.path);
            files.push({ path: rel, bytes: new Uint8Array(await blob.arrayBuffer()) });
          } catch {
            /* unreadable entry — skip */
          }
        }
      }
    };
    await walk(DOS_DIR, "");
    return files;
  }

  // FS.trackingDelegate sink (sync). Coalesce into pending sets + debounce.
  function onFsChange(c) {
    if (c.kind === "write") {
      pendingDeletes.delete(c.path);
      pendingWrites.add(c.path);
    } else if (c.kind === "delete") {
      pendingWrites.delete(c.path);
      pendingDeletes.add(c.path);
    } else if (c.kind === "move") {
      if (c.from) {
        pendingWrites.delete(c.from);
        pendingDeletes.add(c.from);
      }
      if (c.to) {
        pendingDeletes.delete(c.to);
        pendingWrites.add(c.to);
      }
    }
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }

  async function flush() {
    flushTimer = null;
    await persistCaptured(await capturePending());
  }

  // Drain the pending sets, reading current bytes off the live FS NOW
  // (must run before shutdown). Returns a self-contained job.
  async function capturePending() {
    const { readCFile } = await import("./engine.js");
    const writes = [...pendingWrites].map((rel) => ({ rel, bytes: readCFile(rel) }));
    const deletes = [...pendingDeletes];
    pendingWrites.clear();
    pendingDeletes.clear();
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    return { writes, deletes };
  }

  // Apply a captured job to the VFS. All paths are confined to DOS_DIR.
  async function persistCaptured({ writes, deletes }) {
    for (const { rel, bytes } of writes) {
      if (!bytes) continue; // gone since capture — a delete will cover it
      await ensureParents(rel);
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      await write(DOS_DIR + "/" + rel, {
        type: "file",
        blob,
        mime: "application/octet-stream",
        size: blob.size,
        origName: rel.split("/").pop(),
      }).catch((e) => console.warn("[dosbox] persist write:", rel, e));
    }
    for (const rel of deletes) {
      await remove(DOS_DIR + "/" + rel).catch(() => {}); // may already be gone
    }
  }

  async function ensureParents(rel) {
    const parts = rel.split("/");
    parts.pop(); // drop the filename
    let cur = DOS_DIR;
    for (const seg of parts) {
      cur += "/" + seg;
      await ensureDir(cur);
    }
  }

  return { show, hide, isVisible, openFile, onQuit };
}

async function ensureDir(path) {
  const e = await stat(path).catch(() => null);
  if (!e) await mkdir(path).catch(() => {});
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
