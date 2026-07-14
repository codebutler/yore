// tic80-window.ts — the DOM-owning driver for TIC-80. The toolkit view
// (view.ts) builds the letterboxed stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the emscripten <canvas>, the boot/error
// overlays, the SDL canvas refocus, and the boot/reboot + two-way VFS-mirror +
// cartridge-open lifecycle — lives here. Same seam as dosbox/dosbox-window.ts:
// a typed `.ts` driver reached from index.ts. DOM-typed: checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it from
// the no-DOM gate), zero `any` — the `.hostEl()` element arrives as `unknown`
// and is cast once. engine.js / tic80-worker.js / fs-snapshot.js stay
// `.js` modules (the wasm host + worker + snapshot-diff logic).
//
// The console's filesystem is bridged to the VFS folder /Home/TIC-80: its
// contents are seeded into TIC-80's persist dir at boot (so `dir` lists them),
// every in-console save is mirrored back out (snapshot diff on the post-save
// syncfs — see engine.js), and Filer-side changes are pushed into the live FS
// (the shared js/wasm-fs createVfsMirror). On first launch ever the bundled
// cartridges are copied into /Home/TIC-80 (into the VFS, so Filer deletes stick).

import { write, readBlob } from "../../vfs/index.js";
import { readVfsTree, ensureVfsDir, createVfsMirror } from "../../wasm-fs/index.js";
import { alertDialog } from "../../dialog.js";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";

// Structural slices of the .js engine seam (engine.js is checkJs:false).
interface FsBridge {
  readFile(rel: string): Uint8Array | null;
  writeFile(rel: string, bytes: Uint8Array): void;
  mkdir(rel: string): void;
  removePath(rel: string): void;
  dirExists(rel: string): boolean;
}
interface EngineInstance {
  bridge: FsBridge;
  snapshot: Map<string, unknown>;
  resetSnapshot(): void;
  persistReady: Promise<unknown>;
  consoleReady: Promise<unknown>;
}
interface EngineModule {
  bootEngine(opts: {
    canvas: HTMLCanvasElement;
    onPersistReady(i: EngineInstance): void;
    onChanges(changes: unknown[]): void;
  }): Promise<EngineInstance>;
  shutdownEngine(): void;
  getInstance(): EngineInstance | null;
  typeCommand(cmd: string): void;
}

// The VFS folder bridged to TIC-80's filesystem.
const TIC_DIR = "/Home/TIC-80";

// Bundled cartridges (vendor/tic80/carts/ — see SOURCE.md there for the
// per-cart license/provenance table). Copied into /Home/TIC-80 only when that
// folder doesn't exist yet.
const BUNDLED_CARTS = ["8_bit_panda.tic", "wolf_80.tic", "grow_quickly.tic", "nibiruman.tic"];

// The classic template.html stage, verbatim (SDL/emscripten looks the canvas up
// via specialHTMLTargets in engine.js; keep the id stable).
const STAGE_HTML = `
  <div class="tic80-stage" data-state="idle">
    <canvas class="tic80-canvas" id="tic80-canvas" width="240" height="136"
            tabindex="-1" oncontextmenu="event.preventDefault()"></canvas>
    <div class="tic80-overlay" data-when="idle">
      <span class="px-icon px-cartridge tic80-bigicon"></span>
      <p class="tic80-msg">Booting TIC-80…</p>
    </div>
    <div class="tic80-overlay" data-when="error" hidden>
      <span class="px-icon px-info-box tic80-bigicon"></span>
      <p class="tic80-msg tic80-errmsg">TIC-80 failed to start.</p>
    </div>
  </div>`;

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
cb-body { padding: 0; }
.tic80-stage {
  position: relative; overflow: hidden; width: 100%; height: 100%;
  background: #1a1c2c; display: flex; align-items: center; justify-content: center;
}
.tic80-canvas {
  display: block; width: 100%; height: 100%;
  image-rendering: pixelated; image-rendering: crisp-edges; background: #1a1c2c; outline: 0;
}
.tic80-stage[data-state="ready"] .tic80-overlay { display: none; }
.tic80-stage:not([data-state="ready"]) .tic80-canvas { visibility: hidden; }
.tic80-overlay {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; text-align: center;
  padding: 24px; background: #1a1c2c; color: #94b0c2;
}
.tic80-overlay[hidden] { display: none; }
.tic80-stage:not([data-state="idle"]) .tic80-overlay[data-when="idle"] { display: none; }
.tic80-bigicon { width: 44px; height: 44px; opacity: 0.85; }
.tic80-msg { margin: 0; font-size: 18px; letter-spacing: 0.04em; }
.tic80-errmsg { color: #b13e53; }`;

const styledRoots = new WeakSet<Node>();
function ensureStyles(host: HTMLElement): void {
  const root = host.getRootNode() as ShadowRoot | Document | null;
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface Tic80Driver {
  /** Start-menu launch / re-show: boot (or focus) the runtime. */
  boot(): Promise<unknown>;
  /** file-opener entry point (.tic cartridge) — reboot + load + run. */
  openFile(entry: unknown): Promise<void>;
  teardown(): Promise<void>;
}

export function createTic80Driver(hostEl: unknown): Tic80Driver {
  const host = hostEl as HTMLElement;
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  let mirror: ReturnType<typeof createVfsMirror> | null = null; // current session's VFS mirror

  // The engine's fs bridge only exists once the runtime mounts its persist dir;
  // the mirror is created before boot (so no early write is missed), so hand it
  // a late-bound delegate. Pre-boot flushes just see nulls. (Same as DOSBox.)
  const bridgeRef: { current: FsBridge | null } = { current: null };
  const lazyBridge = {
    readFile: (rel: string) => bridgeRef.current?.readFile(rel) ?? null,
    writeFile: (rel: string, bytes: Uint8Array) => bridgeRef.current?.writeFile(rel, bytes),
    mkdir: (rel: string) => bridgeRef.current?.mkdir(rel),
    removePath: (rel: string) => bridgeRef.current?.removePath(rel),
    dirExists: (rel: string) => bridgeRef.current?.dirExists(rel) ?? false,
  };

  // SDL pulls keys off the focused canvas; pointer activity on the chrome would
  // steal focus, so re-grab it. Query the canvas live each time. Attach once to
  // the cb-window (found via the shadow host), matching the classic setup().
  const canvasRoot = host.getRootNode() as ShadowRoot | null;
  const win = ((canvasRoot?.host || host) as HTMLElement).closest<HTMLElement>(WINDOW_SEL);
  if (win) {
    const refocus = () => {
      const c = host.querySelector<HTMLCanvasElement>(".tic80-canvas");
      if (c && c.isConnected && canvasRoot?.activeElement !== c) {
        c.focus({ preventScroll: true });
      }
    };
    win.addEventListener("pointerdown", refocus, true);
    win.addEventListener("focusin", refocus, true);
  }

  // First launch ever: create /Home/TIC-80 and copy the bundled carts in. A
  // folder that already HAS carts is left as the user keeps it. (Gate on actual
  // contents, not stat — stat resolves truthy for a not-yet-created dir.)
  async function ensureTicDir(): Promise<void> {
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

  // Boot the runtime into the window (no-op focus when already running).
  // Returns the engine instance once running, null if boot bailed. Owns the
  // emulator slot: only one classic-script SDL engine (DOOM/ScummVM/TIC-80) can
  // run at a time since they share emscripten's window globals.
  async function boot(): Promise<EngineInstance | null> {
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

    // Hold the slot only while an engine is actually running; release it on any
    // bail-out. A live engine is released later by onQuit → teardown.
    let running = false;
    try {
      const engine = (await import("./engine.js")) as unknown as EngineModule;
      if (engine.getInstance()) {
        const c = host.querySelector<HTMLCanvasElement>(".tic80-canvas");
        queueMicrotask(() => c?.focus({ preventScroll: true }));
        running = true;
        return engine.getInstance();
      }

      const stage = host.querySelector<HTMLElement>(".tic80-stage");
      const canvas = host.querySelector<HTMLCanvasElement>(".tic80-canvas");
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
          // overwrite differing bytes, drop mirrored files the VFS no longer
          // has), then baseline the snapshot and open the inbound (Filer → FS)
          // half of the mirror.
          onPersistReady(i: EngineInstance) {
            bridgeRef.current = i.bridge;
            i.resetSnapshot();
            const vfsPaths = new Set(seed.map((f) => f.path));
            for (const rel of i.snapshot.keys()) {
              if (!vfsPaths.has(rel)) i.bridge.removePath(rel);
            }
            for (const f of seed) i.bridge.writeFile(f.path, f.bytes);
            mirror?.install();
          },
          onChanges(changes: unknown[]) {
            for (const c of changes)
              mirror?.onChange(c as Parameters<NonNullable<typeof mirror>["onChange"]>[0]);
          },
        });
        stage.setAttribute("data-state", "ready");
        queueMicrotask(() => canvas.focus({ preventScroll: true }));
        running = true;
        return inst;
      } catch (err) {
        console.warn("[tic80] boot failed:", err);
        stage.setAttribute("data-state", "error");
        const errEl = host.querySelector<HTMLElement>('.tic80-overlay[data-when="error"]');
        const msg = host.querySelector<HTMLElement>(".tic80-errmsg");
        if (errEl) errEl.hidden = false;
        if (msg)
          msg.textContent =
            "TIC-80 failed to start: " +
            String((err as { message?: unknown } | null)?.message || err);
        return null;
      }
    } finally {
      if (acquired && !running) releaseSlot("tic80");
    }
  }

  // file-opener entry point for .tic cartridges. The cart is written into
  // TIC-80's filesystem (under its plain name) and loaded+run via synthesized
  // console input. A running session is rebooted first — a running game would
  // swallow the keystrokes (same reboot semantics as DOSBox's openFile).
  async function openFile(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path?: string; origName?: string; name?: string } | null;
    if (!entry?.path) return;
    const name = ticName(entry.origName || entry.name || "cart.tic");
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await (await readBlob(entry.path)).arrayBuffer());
    } catch (err) {
      console.warn("[tic80] cart read failed:", err);
      return;
    }

    const engine = (await import("./engine.js")) as unknown as EngineModule;
    if (engine.getInstance()) await teardown();
    const inst = await boot();
    if (!inst) return;

    // Wait for the persist dir + VFS seed AND the interactive console prompt
    // (keystrokes typed during the boot animation fall into the void), write the
    // cart where the console can see it, then type.
    await inst.persistReady;
    await inst.consoleReady;
    inst.bridge?.writeFile(name, bytes);
    await new Promise((r) => setTimeout(r, 400));
    engine.typeCommand("load " + name + "\nrun\n");
  }

  // Flush the mirror and tear the wasm down (no-ops when not running).
  async function teardown(): Promise<void> {
    const engine = (await import("./engine.js").catch(
      () => null,
    )) as unknown as EngineModule | null;
    if (mirror) {
      await mirror.dispose().catch((e: unknown) => console.warn("[tic80] mirror flush failed:", e));
      mirror = null;
    }
    try {
      // shutdownEngine releases the emulator slot internally (see engine.js).
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[tic80] teardown failed:", e);
    }
    bridgeRef.current = null;
  }

  return { boot, openFile, teardown };
}

// TIC-80's console balks at spaces/odd characters in filenames — keep
// letters/digits/_/- and the .tic extension.
function ticName(name: string): string {
  const stem = name.replace(/\.tic$/i, "");
  const clean = stem.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "cart";
  return clean + ".tic";
}
