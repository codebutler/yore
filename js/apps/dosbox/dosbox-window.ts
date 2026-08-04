// dosbox-window.ts — the DOM-owning driver for DOSBox. The toolkit view
// (view.ts) builds the black stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the emulator <canvas>, the boot/error
// overlays, the SDL canvas refocus, and the boot/reboot lifecycle — lives here.
// Same seam as cam/cam-window.ts + machines/screen-host: a typed `.ts` driver
// reached from index.ts. DOM-typed: checked with the real `dom` lib by
// tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — the `.hostEl()` element arrives as `unknown` and is cast
// once. The actual emulator lives OFF-thread now: engine.ts spawns the worker,
// transfers the canvas, and runs the sync-VFS servicer; this driver just owns
// the window chrome + boot/reboot. It imports engine.ts's real `DosProgram` type.
//
// Launched from the Start menu it mounts a persistent C: drive that is a LIVE
// VFSFS view of /Home/Library/DOS: the emulator runs in a worker and its guest
// FS syscalls are serviced synchronously against YoreFS over a SharedArrayBuffer
// (js/apps/dosbox/engine.ts), so writes stream straight through — no bulk copy,
// no two-way mirror. Opened on a DOS program it instead boots a transient C: with
// just that file mounted — no write-through. DOSBox's wasm is single-instance, so
// any (re)boot tears down the live session and spawns a fresh worker in the same
// window (swapping in a clean canvas so the old OffscreenCanvas transfer is gone).

import { readBlob } from "../../vfs/index.ts";
import { WINDOW_SEL } from "../../window-manager/window-el.ts";
import { wrapEl } from "../../../sdk/platform/dom.ts";
import { createEngineHost } from "../../../sdk/platform/engine-host.ts";
import type { DosProgram as BootProgram } from "./engine.ts";

// The stage container (canvas is created + attached by EngineHost).
const STAGE_HTML = `
  <div class="dosbox-stage" data-state="idle">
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
yore-body { padding: 0; }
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

const styledRoots = new WeakSet<Node>();
function ensureStyles(host: HTMLElement): void {
  const root = host.getRootNode() as ShadowRoot | Document | null;
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface DosboxDriver {
  /** Start-menu launch / re-show: boot (or focus) the persistent C: drive. */
  showDefault(): Promise<void>;
  /** file-opener entry point (.exe/.com/.bat/.zip) — transient boot. */
  openFile(entry: unknown): Promise<void>;
  teardown(): Promise<void>;
}

export function createDosboxDriver(
  hostEl: unknown,
  chrome: { setTitle(t: string): void },
): DosboxDriver {
  const host = hostEl as HTMLElement;
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  // SDL pulls keys off the focused canvas; any pointer activity inside the
  // window (titlebar, padding) would steal focus, so re-grab it. Query the
  // canvas live each time — a reboot swaps it. Attach once to the yore-window
  // (found via the shadow host), matching the classic wireUp().
  const canvasRoot = host.getRootNode() as ShadowRoot | null;
  const win = ((canvasRoot?.host || host) as HTMLElement).closest<HTMLElement>(WINDOW_SEL);
  if (win) {
    const refocus = () => {
      const c = host.querySelector<HTMLCanvasElement>(".dosbox-canvas");
      if (c && c.isConnected && canvasRoot?.activeElement !== c) {
        c.focus({ preventScroll: true });
      }
    };
    win.addEventListener("pointerdown", refocus, true);
    win.addEventListener("focusin", refocus, true);
  }

  // (Re)boot the emulator in the window. With no `program`, C:\ is the live
  // VFS-backed persistent drive; with one, a transient in-memory C: holds just
  // that file/zip. A reboot spawns a fresh worker + a clean canvas (the old
  // OffscreenCanvas transfer can't be reused).
  async function bootInto({
    program = null,
    label,
  }: { program?: BootProgram | null; label?: string } = {}): Promise<void> {
    const stage = host.querySelector<HTMLElement>(".dosbox-stage");
    if (!stage) return;

    const engine = await import("./engine.ts");
    if (engine.getInstance()) {
      engine.shutdownEngine();
      // Clear the stage canvas for a fresh boot; EngineHost will create a new one
      const oldCanvas = stage.querySelector("canvas");
      oldCanvas?.remove();
    }
    stage.setAttribute("data-state", "idle");

    try {
      // Create an El wrapper for the stage container
      const stageEl = wrapEl(stage);

      // Create the EngineHost, which will create and attach the canvas
      const engineHost = createEngineHost({
        canvasId: "dosbox-canvas",
        sizing: "attr-driven",
        attach: stageEl,
        size: { width: 640, height: 400 },
        tabIndex: -1,
        contextMenu: "suppress",
      });

      await engine.bootEngine({
        host: engineHost,
        program,
        onTitle: (t: string) => chrome.setTitle("DOSBox — " + t),
      });
      stage.setAttribute("data-state", "ready");
      chrome.setTitle(label ? "DOSBox — " + label : "DOSBox");
      engineHost.focus();
    } catch (err) {
      console.warn("[dosbox] boot failed:", err);
      stage.setAttribute("data-state", "error");
      const errEl = host.querySelector<HTMLElement>('.dosbox-overlay[data-when="error"]');
      const msg = host.querySelector<HTMLElement>(".dosbox-errmsg");
      if (errEl) errEl.hidden = false;
      if (msg)
        msg.textContent =
          "DOSBox failed to start: " +
          String((err as { message?: unknown } | null)?.message || err);
    }
  }

  async function showDefault(): Promise<void> {
    const { getInstance } = await import("./engine.ts");
    if (getInstance()) {
      // Already running — just focus the canvas (don't disturb the session).
      const c = host.querySelector<HTMLCanvasElement>("canvas");
      queueMicrotask(() => c?.focus({ preventScroll: true }));
      return;
    }
    await bootInto(); // persistent /Home/Library/DOS mount
  }

  async function openFile(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path?: string; origName?: string; name?: string } | null;
    if (!entry?.path) return;
    const display = entry.origName || entry.name || "PROGRAM";
    const ext = display.slice(display.lastIndexOf(".")).toLowerCase();

    let blob: Blob;
    try {
      blob = await readBlob(entry.path);
    } catch (err) {
      console.warn("[dosbox] read failed:", err);
      await bootInto(); // fall back to the persistent drive
      return;
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (ext === ".zip") {
      await bootInto({ program: { zipBytes: bytes }, label: display });
      return;
    }
    await bootInto({
      program: { bytes, name: toDosName(display), run: toDosName(display) },
      label: display,
    });
  }

  async function teardown(): Promise<void> {
    const engine = await import("./engine.ts").catch(() => null);
    try {
      engine?.shutdownEngine();
    } catch (e) {
      console.warn("[dosbox] quit teardown failed:", e);
    }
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
