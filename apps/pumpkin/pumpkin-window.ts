// Retained driver for PumpkinOS. Manages mode state, loading/error overlays,
// fresh retained Canvas creation per boot/mode-switch, live `.prc`/`.pdb`
// deployment, and clean teardown. DOM-free (checked by tsconfig.nodom.json).

import { loadAppModule } from "../../sdk/system/apps.ts";
import { openFileDialog } from "../../sdk/system/dialog.ts";
import { appDataFolder, readBlob } from "../../sdk/system/files.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { ensureVfsDir } from "../../sdk/lib/wasm-fs.ts";
import {
  PUMPKIN_DIMENSIONS,
  startPumpkin,
  type PumpkinFile,
  type PumpkinMode,
  type PumpkinSession,
} from "../../sdk/lib/pumpkin.ts";
import {
  Box,
  Canvas,
  Text,
  hexColor as hex,
  rgbColor as rgb,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import type { PumpkinViewControls } from "./view.ts";

const MODE_PREF_KEY = "yore-pumpkin-mode";

export function readSavedPumpkinMode(): PumpkinMode {
  return storage.get(MODE_PREF_KEY) === "handheld" ? "handheld" : "desktop";
}

export interface PumpkinDriver {
  boot(): Promise<void>;
  installFromPath(path: string): Promise<void>;
  teardown(): Promise<void>;
}

function basenameOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function createPumpkinDriver(
  view: PumpkinViewControls,
  window: Window,
  initialMode: PumpkinMode,
): PumpkinDriver {
  let mode: PumpkinMode = initialMode;
  let closed = false;
  const isClosed = () => closed;
  const driverAbort = new AbortController();
  let bootGeneration = 0;
  let session: PumpkinSession | null = null;
  let bootAbort: AbortController | null = null;
  let bootPromise: Promise<void> | null = null;
  let engineCanvas: Canvas | null = null;
  const pendingInstalls: PumpkinFile[] = [];

  const syncModeChecks = (next: PumpkinMode) => {
    view.desktopChecked.set(next === "desktop");
    view.handheldChecked.set(next === "handheld");
  };
  syncModeChecks(mode);

  const stage = new Box()
    .relative()
    .clip()
    .fill()
    .background(hex("#000"))
    .flexRow()
    .items("center")
    .justify("center");

  const decorateOverlay = (box: Box): Box =>
    box
      .background(hex("#0b0704"))
      .radialGradient("ellipse", 50, 50, [
        { color: rgb(110, 58, 18, 0.42) },
        { color: rgb(0, 0, 0, 0.9), position: 68 },
      ])
      .foreground(hex("#eee"))
      .font("'VT323', monospace");

  const brandTitle = () =>
    new Text("PumpkinOS")
      .style("inline")
      .workbenchFont()
      .size(38)
      .letterSpacing(0.12)
      .foreground(hex("#e8832a"))
      .textShadow(rgb(0, 0, 0, 0.7), 0, 2, 0);

  const loadingText = new Text("Booting PumpkinOS…").style("inline").size(16).opacity(0.85);
  const loadingOverlay = decorateOverlay(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(8)
    .align("center")
    .p(24)
    .children([brandTitle(), loadingText]);

  const errorText = new Text("PumpkinOS failed to start.")
    .style("inline")
    .size(16)
    .foreground(hex("#f29d8e"));
  const errorOverlay = decorateOverlay(new Box())
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(8)
    .align("center")
    .p(24)
    .display("none")
    .children([brandTitle(), errorText]);

  stage.children([loadingOverlay, errorOverlay]);
  view.stageHost.child(stage);

  async function stopSession(): Promise<void> {
    bootGeneration++;
    const abort = bootAbort;
    bootAbort = null;
    abort?.abort();
    const active = session;
    session = null;
    if (active) {
      await active.dispose().catch((e: unknown) => {
        console.warn("[pumpkin] session dispose failed:", e);
      });
    }
    bootPromise = null;
    if (engineCanvas) {
      stage.remove(engineCanvas);
      engineCanvas.dispose();
      engineCanvas = null;
    }
  }

  async function boot(): Promise<void> {
    if (isClosed()) return;
    if (session) {
      queueMicrotask(() => engineCanvas?.focus());
      return;
    }
    if (bootPromise) return bootPromise;

    const generation = ++bootGeneration;
    const abort = new AbortController();
    bootAbort = abort;

    loadingText.text(
      mode === "handheld" ? "Booting PumpkinOS (Handheld DIA)…" : "Booting PumpkinOS…",
    );
    loadingOverlay.display("flex");
    errorOverlay.display("none");

    const canvas = new Canvas()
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

    const queued = pendingInstalls.splice(0);
    const run = (async () => {
      try {
        const started = await startPumpkin(canvas, {
          mode,
          initialFiles: queued,
          signal: abort.signal,
          onDeployed: (name) => {
            console.log("[pumpkin] deployed:", name);
          },
          onFailure: (message) => {
            if (isClosed() || generation !== bootGeneration) return;
            loadingOverlay.display("none");
            errorText.text(`PumpkinOS stopped: ${message}`);
            errorOverlay.display("flex");
            canvas.opacity(0);
            session = null;
          },
        });
        if (isClosed() || generation !== bootGeneration) {
          await started.dispose();
          return;
        }
        session = started;
        loadingOverlay.display("none");
        errorOverlay.display("none");
        canvas.opacity(1);
        canvas.focus();
      } catch (error) {
        if (abort.signal.aborted || isClosed() || generation !== bootGeneration) return;
        console.warn("[pumpkin] boot failed:", error);
        loadingOverlay.display("none");
        errorText.text(
          `PumpkinOS failed to start: ${error instanceof Error ? error.message : String(error)}`,
        );
        errorOverlay.display("flex");
        canvas.opacity(0);
      } finally {
        if (generation === bootGeneration) bootPromise = null;
      }
    })();

    bootPromise = run;
    return run;
  }

  async function switchMode(nextMode: PumpkinMode): Promise<void> {
    if (isClosed() || mode === nextMode) return;
    mode = nextMode;
    storage.set(MODE_PREF_KEY, nextMode);
    syncModeChecks(nextMode);
    await stopSession();
    if (isClosed()) return;
    const dims = PUMPKIN_DIMENSIONS[nextMode];
    window.setBodySize(dims.width, dims.height);
    await boot();
  }

  async function installFromPath(path: string): Promise<void> {
    if (isClosed() || !path) return;
    let bytes: Uint8Array;
    try {
      const blob = await readBlob(path);
      bytes = new Uint8Array(await blob.arrayBuffer());
    } catch (error) {
      console.warn("[pumpkin] failed to read PRC/PDB:", path, error);
      return;
    }
    if (isClosed()) return;
    const file: PumpkinFile = { name: basenameOf(path) || "app.prc", bytes };
    if (session) {
      session.installFile(file);
      engineCanvas?.focus();
      return;
    }
    pendingInstalls.push(file);
    await boot();
  }

  async function restart(): Promise<void> {
    if (isClosed()) return;
    await stopSession();
    if (!isClosed()) await boot();
  }

  async function openInstallDialog(): Promise<void> {
    if (isClosed()) return;
    const path = await openFileDialog({
      title: "Install PalmOS App or Database",
      fileAccept: ".prc,.pdb",
      okLabel: "Install",
      parent: window,
      signal: driverAbort.signal,
    });
    if (path) await installFromPath(path);
  }

  async function openPalmFolder(): Promise<void> {
    if (isClosed()) return;
    const dir = appDataFolder("pumpkin");
    await ensureVfsDir(dir);
    const filer = await loadAppModule("filer");
    await filer.openFile?.({ path: dir });
  }

  view.commands.install.onRun(() => openInstallDialog());
  view.commands.modeDesktop.onRun(() => switchMode("desktop"));
  view.commands.modeHandheld.onRun(() => switchMode("handheld"));
  view.commands.openFolder.onRun(() => openPalmFolder());
  view.commands.restart.onRun(() => restart());

  async function teardown(): Promise<void> {
    if (isClosed()) return;
    closed = true;
    driverAbort.abort();
    await stopSession();
  }

  return { boot, installFromPath, teardown };
}
