// dosbox-window.ts — the driver for DOSBox. The toolkit view (view.ts) builds
// the black stage host and hands it here as a Box; this file owns the
// boot/error overlays and the boot/reboot lifecycle. Canvas realization,
// focus/refocus, input routing, and OffscreenCanvas transfer stay behind the
// retained renderer. The actual emulator lives OFF-thread: engine.ts spawns
// the worker, transfers the retained Canvas, and runs the sync-VFS servicer;
// this driver owns only window chrome + boot/reboot.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage and overlays are direct Widget composition.
//
// Launched from the Start menu it mounts a persistent C: drive that is a LIVE
// VFSFS view of /Home/Library/dosbox: the emulator runs in a worker and its guest
// FS syscalls are serviced synchronously against YoreFS over a SharedArrayBuffer
// (apps/dosbox/engine.ts), so writes stream straight through — no bulk copy,
// no two-way mirror. Opened on a DOS program it instead boots a transient C: with
// just that file mounted — no write-through. DOSBox's wasm is single-instance, so
// any (re)boot tears down the live session and spawns a fresh worker + a fresh
// retained Canvas in the same window (OffscreenCanvas transfer can't be reused,
// so a reboot always gets a fresh Canvas).

import { readBlob } from "../../sdk/system/files.ts";
import {
  Box,
  Canvas,
  Icon,
  hexColor as hex,
  rgbColor as rgb,
  type Window,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { DosProgram as BootProgram } from "./engine.ts";
import { isBootCancelled } from "../../sdk/lib/emscripten.ts";

export interface DosboxDriver {
  /** Start-menu launch / re-show: boot (or focus) the persistent C: drive. */
  showDefault(): Promise<void>;
  /** file-opener entry point (.exe/.com/.bat/.zip) — transient boot. */
  openFile(entry: unknown): Promise<void>;
  teardown(): Promise<void>;
}

export function createDosboxDriver(host: Box, window: Window): DosboxDriver {
  const stage = new Box()
    .relative()
    .clip()
    .fill()
    .background(hex("#000"))
    .flexRow()
    .items("center")
    .justify("center");
  const decorateOverlay = (overlay: Box): Box =>
    overlay
      .background(hex("#000"))
      .radialGradient("ellipse", 50, 50, [
        { color: rgb(0, 40, 0, 0.35) },
        { color: rgb(0, 0, 0, 0.9), position: 70 },
      ]);
  const idleOverlay = decorateOverlay(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .align("center")
    .p(24)
    .foreground(hex("#cfe8cf"))
    .font("'VT323', monospace")
    .children([
      new Icon("computer").w(44).h(44).opacity(0.85),
      new Text("Booting DOSBox…").style("inline").m(0).size(18).letterSpacing(0.04),
    ]);
  const errorMsg = new Text("DOSBox failed to start.")
    .style("inline")
    .m(0)
    .size(18)
    .letterSpacing(0.04)
    .foreground(hex("#e8a"));
  const errorOverlay = decorateOverlay(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .align("center")
    .p(24)
    .foreground(hex("#cfe8cf"))
    .font("'VT323', monospace")
    .display("none")
    .children([new Icon("info-box").w(44).h(44).opacity(0.85), errorMsg]);
  stage.children([idleOverlay, errorOverlay]);
  host.child(stage);

  // The retained Canvas for the current boot — reassigned on every
  // (re)boot, since DOSBox's wasm can't be re-instantiated in place and a
  // transferred canvas can't be transferred a second time.
  let engineCanvas: Canvas | null = null;
  let closed = false;
  // Dynamic imports and engine readiness can finish after the window closes.
  function isClosed(): boolean {
    return closed;
  }

  // (Re)boot the emulator in the window. With no `program`, C:\ is the live
  // VFS-backed persistent drive; with one, a transient in-memory C: holds just
  // that file/zip. A reboot spawns a fresh worker + retained Canvas.
  async function bootInto({
    program = null,
    label,
  }: { program?: BootProgram | null; label?: string } = {}): Promise<void> {
    if (isClosed()) return;
    const engine = await import("./engine.ts");
    if (isClosed()) return;
    // Always cancel — getInstance() is null while boot is still in
    // `await ready`, and a reboot must not inherit that in-flight worker.
    engine.shutdownEngine();
    if (engineCanvas) {
      stage.remove(engineCanvas);
      engineCanvas.dispose();
      engineCanvas = null;
    }
    idleOverlay.display("flex");
    errorOverlay.display("none");

    try {
      const canvas = new Canvas()
        // The DOS framebuffer has no alpha (measured: min alpha 255).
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
      if (isClosed()) return;

      await engine.bootEngine({
        host: canvas,
        program,
        onTitle: (t: string) => window.title("DOSBox — " + t),
      });
      canvas.opacity(1);
      idleOverlay.display("none");
      window.title(label ? "DOSBox — " + label : "DOSBox");
      canvas.focus();
    } catch (err) {
      if (isBootCancelled(err)) return;
      console.warn("[dosbox] boot failed:", err);
      idleOverlay.display("none");
      errorOverlay.display("flex");
      errorMsg.text(
        "DOSBox failed to start: " + String((err as { message?: unknown } | null)?.message || err),
      );
    }
  }

  async function showDefault(): Promise<void> {
    if (isClosed()) return;
    const { getInstance } = await import("./engine.ts");
    if (isClosed()) return;
    const inst = getInstance();
    if (inst) {
      // Already running — just focus the canvas (don't disturb the session).
      queueMicrotask(() => inst.host.focus());
      return;
    }
    await bootInto(); // persistent /Home/Library/dosbox mount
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
    if (isClosed()) return;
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
    closed = true;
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
