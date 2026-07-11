// dosbox-window.ts — the DOM-owning driver for DOSBox. The toolkit view
// (view.ts) builds the black stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the emulator <canvas>, the boot/error
// overlays, the SDL canvas refocus, and the boot/reboot + two-way VFS-mirror
// lifecycle — lives here. Same seam as cam/cam-window.ts + machines/screen-host:
// a typed `.ts` driver reached from index.ts, kept off the no-DOM gate by never
// spelling a DOM lib type by name (every DOM value is `any` off `globalThis` or
// the already-`any` host). engine.js stays a `.js` module (the wasm host).
//
// Launched from the Start menu it mounts a persistent C: drive backed by the VFS
// folder /Home/Library/DOS (seeded at boot, mirrored live both ways via the
// shared js/wasm-fs createVfsMirror). Opened on a DOS program it instead boots a
// transient C: with just that file mounted — no write-through. DOSBox's wasm is
// single-instance, so any (re)boot tears down the live session and starts fresh
// in the same window (swapping in a clean canvas to drop SDL's old listeners).

import { readBlob } from "../../vfs/index.js";
import { readVfsTree, createVfsMirror } from "../../wasm-fs/index.js";

const g: any = globalThis;

// The VFS folder that backs the persistent C: drive.
const DOS_DIR = "/Home/Library/DOS";

// The classic template.html stage, verbatim (SDL/emscripten looks the canvas up
// by id; keep it stable).
const STAGE_HTML = `
  <div class="dosbox-stage" data-state="idle">
    <canvas class="dosbox-canvas" id="dosbox-canvas" width="640" height="400"></canvas>
    <div class="dosbox-overlay" data-when="idle">
      <span class="px-icon px-computer dosbox-bigicon"></span>
      <p class="dosbox-msg">Booting DOSBox…</p>
    </div>
    <div class="dosbox-overlay" data-when="error" hidden>
      <span class="px-icon px-info-box dosbox-bigicon"></span>
      <p class="dosbox-msg dosbox-errmsg">DOSBox failed to start.</p>
    </div>
  </div>`;

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
cb-body { padding: 0; }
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

const styledRoots = new WeakSet<any>();
function ensureStyles(host: any): void {
  const root = host.getRootNode?.();
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new g.CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface DosboxDriver {
  /** Start-menu launch / re-show: boot (or focus) the persistent C: drive. */
  showDefault(): Promise<void>;
  /** file-opener entry point (.exe/.com/.bat/.zip) — transient boot. */
  openFile(entry: any): Promise<void>;
  teardown(): Promise<void>;
}

export function createDosboxDriver(host: any, chrome: { setTitle(t: string): void }): DosboxDriver {
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  // Write-through state for the persistent mount. `persistent` gates mirroring
  // so a transient single-file boot never touches DOS_DIR.
  let persistent = false;
  let mirror: any = null; // js/wasm-fs createVfsMirror for the current session

  // The engine's fs bridge only exists once a boot completes; the mirror is
  // created before boot (so no early write is missed), so hand it a late-bound
  // delegate. Pre-boot flushes just see nulls.
  const bridgeRef: { current: any } = { current: null };
  const lazyBridge = {
    readFile: (rel: string) => bridgeRef.current?.readFile(rel) ?? null,
    writeFile: (rel: string, bytes: any) => bridgeRef.current?.writeFile(rel, bytes),
    mkdir: (rel: string) => bridgeRef.current?.mkdir(rel),
    removePath: (rel: string) => bridgeRef.current?.removePath(rel),
    dirExists: (rel: string) => bridgeRef.current?.dirExists(rel) ?? false,
  };

  // SDL2 pulls keys off the focused canvas; any pointer activity inside the
  // window (titlebar, padding) would steal focus, so re-grab it. Query the
  // canvas live each time — a reboot swaps it. Attach once to the cb-window
  // (found via the shadow host), matching the classic wireUp().
  const canvasRoot = host.getRootNode?.();
  const win = (canvasRoot?.host || host).closest?.("cb-window");
  if (win) {
    const refocus = () => {
      const c = host.querySelector(".dosbox-canvas");
      if (c && c.isConnected && canvasRoot.activeElement !== c) {
        c.focus({ preventScroll: true });
      }
    };
    win.addEventListener("pointerdown", refocus, true);
    win.addEventListener("focusin", refocus, true);
  }

  // (Re)boot the emulator in the window. Exactly one of `program` (transient
  // single-file/zip) or `mount` (persistent folder) is meaningful.
  async function bootInto({
    program = null,
    mount = null,
    label,
  }: { program?: any; mount?: any; label?: string } = {}): Promise<void> {
    const stage = host.querySelector(".dosbox-stage");
    let canvas = host.querySelector(".dosbox-canvas");
    if (!stage || !canvas) return;

    const engine: any = await import("./engine.js");
    // Flush the outgoing session's pending writes + unhook inbound before the FS
    // it reads from is torn down.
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
      chrome.setTitle(label ? "DOSBox — " + label : "DOSBox");
      g.queueMicrotask(() => canvas.focus({ preventScroll: true }));
    } catch (err: any) {
      console.warn("[dosbox] boot failed:", err);
      stage.setAttribute("data-state", "error");
      const errEl = host.querySelector('.dosbox-overlay[data-when="error"]');
      const msg = host.querySelector(".dosbox-errmsg");
      if (errEl) errEl.hidden = false;
      if (msg) msg.textContent = "DOSBox failed to start: " + (err?.message || err);
    } finally {
      if (program && "zipUrl" in program) g.URL.revokeObjectURL(program.zipUrl);
    }
  }

  // The persistent-mount payload: /Home/Library/DOS read recursively (created on
  // first run), with outbound changes routed to whatever mirror the current boot
  // owns.
  async function loadMount(): Promise<any> {
    const files = await readVfsTree(DOS_DIR, { ensure: true });
    return { files, onChange: (c: any) => mirror?.onChange(c) };
  }

  async function showDefault(): Promise<void> {
    const { getInstance } = await import("./engine.js");
    if (getInstance()) {
      // Already running — just focus the canvas (don't disturb the session).
      const c = host.querySelector(".dosbox-canvas");
      g.queueMicrotask(() => c?.focus?.({ preventScroll: true }));
      return;
    }
    await bootInto({ mount: await loadMount() });
  }

  async function openFile(entry: any): Promise<void> {
    if (!entry?.path) return;
    const display = entry.origName || entry.name || "PROGRAM";
    const ext = display.slice(display.lastIndexOf(".")).toLowerCase();

    let blob: any;
    try {
      blob = await readBlob(entry.path);
    } catch (err) {
      console.warn("[dosbox] read failed:", err);
      await bootInto({ mount: await loadMount() });
      return;
    }

    if (ext === ".zip") {
      const zipUrl = g.URL.createObjectURL(blob);
      await bootInto({ program: { zipUrl }, label: display });
      return;
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const name = toDosName(display);
    await bootInto({ program: { bytes, name, run: name }, label: display });
  }

  async function teardown(): Promise<void> {
    const engine: any = await import("./engine.js").catch(() => null);
    // Flush pending writes while the FS is still alive, then tear down.
    if (mirror) {
      await mirror.dispose().catch((e: any) => console.warn("[dosbox] quit flush failed:", e));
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
