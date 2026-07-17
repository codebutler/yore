// Executor — classic Mac OS API reimplementation (Executor 2000, vendored
// under vendor/executor/) with two decoration modes (settings.ts):
//
//   frameless (default) — ROOTLESS: no screen window at all. The driver
//     boots the engine on a detached canvas and every Mac window mounts as
//     its own chromeless pc window (rootless-window.ts); the Platinum
//     menubar is a strip at the top of the desktop while Executor is
//     focused. The app has no window of its own — the guest's windows ARE
//     the app's windows (registry-tracked via mountToolkitWindow).
//   framed — the classic single 640×480 screen window (toolkitApp path);
//     also the fallback for software that draws straight to screen memory.
//
// index.ts stays lifecycle-only and DOM-free: every window handle is
// opaque, all DOM lives in executor-window.ts / rootless-window.ts.

import { toolkitApp, mountToolkitWindow, onWindowClose } from "../../gui-app.ts";
import { appWindows, quitApp, killApp, openApp, getProc } from "../../app-registry.ts";
import { showWindowGroup } from "../../window-actions.ts";
import * as tray from "../../taskbar/tray.ts";
import { openContextMenu } from "../../../sdk/gui/menu.ts";
import { confirmDialog } from "../../dialog.ts";
import { buildExecutorView } from "./view.ts";
import { createExecutorDriver, type ExecutorDriver } from "./executor-window.ts";
import {
  executorDecorations,
  setExecutorDecorations,
  type ExecutorDecorations,
} from "./settings.ts";

const TRAY_ID = "executor";

// ── Compatibility Database window (issue #597) ──
// ARDI's old Executor Compatibility Database (598 apps, scraped from the
// archived compat_search.php), opened from the tray menu. Owned by the
// running executor app (app: "executor"), so Shut Down closes it too. The
// in-flight promise IS the cache (the concurrency-safe hand-cache shape from
// CLAUDE.md); it clears on close so the next open mounts fresh.
let compatWin: Promise<{ win: unknown }> | null = null;

async function mountCompatWindow(): Promise<{ win: unknown }> {
  const [{ loadCompatDb }, { buildCompatView }] = await Promise.all([
    import("./compat-store.ts"),
    import("./compat-view.ts"),
  ]);
  const entries = await loadCompatDb();
  const { win } = await mountToolkitWindow(
    {
      app: "executor",
      title: "Executor Compatibility Database",
      width: 860,
      height: 540,
      minWidth: 520,
      minHeight: 320,
    },
    (chrome) => buildCompatView(chrome, entries),
  );
  onWindowClose(win, () => {
    compatWin = null;
  });
  return { win };
}

function openCompatWindow(): void {
  const cached = compatWin;
  if (cached) {
    // Already open — just raise it.
    void cached.then(({ win }) => showWindowGroup(win));
    return;
  }
  compatWin = mountCompatWindow().catch((err: unknown) => {
    compatWin = null;
    console.error("[executor] compatibility db failed to open:", err);
    throw err;
  });
}

// Bring every Mac window forward (relaunch + tray-click path). Raising the
// windows focuses the front one, which re-shows the focus-gated system
// chrome (menubar + Browser launcher band) — the way back in after the
// chrome hid because another app was focused.
function raiseMacWindows(): void {
  for (const w of appWindows("executor")) showWindowGroup(w);
}

// Switch frameless ↔ framed. The mode is picked in create(), so a switch
// is a Mac restart: quit (engine teardown) + relaunch under the new mode.
async function switchDecorations(mode: ExecutorDecorations): Promise<void> {
  const ok = await confirmDialog(
    "Switching the window mode restarts the Mac. Unsaved work in Mac programs will be lost. Restart now?",
    { title: "Executor", okLabel: "Restart", cancelLabel: "Cancel" },
  );
  if (!ok) return;
  setExecutorDecorations(mode);
  await quitApp("executor");
  // quitApp resolves before the deferred teardown drops the record (it
  // waits out the window fade) — relaunching against the dying record
  // would just poke the old instance. Wait for the record to clear.
  for (let i = 0; i < 50 && getProc("executor"); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  void openApp("executor");
}

// One tray icon for both modes: click re-fronts the Mac, the context menu
// carries the mode toggle and Shut Down. Removed in each mode's onQuit
// (tray icons are owned by the running app).
function addTrayIcon(): void {
  tray.add({
    id: TRAY_ID,
    label: "Executor — bring Mac windows to front",
    icon: "px-apple",
    onClick: raiseMacWindows,
    onContextMenu: (e: { preventDefault(): void; clientX: number; clientY: number }) => {
      e.preventDefault();
      const frameless = executorDecorations() === "frameless";
      openContextMenu(e.clientX, e.clientY, [
        { label: "Bring Mac to Front", action: raiseMacWindows },
        { separator: true },
        {
          label: frameless ? "Switch to Single Window…" : "Switch to Frameless Windows…",
          action: () => void switchDecorations(frameless ? "framed" : "frameless"),
        },
        { separator: true },
        { label: "Compatibility…", action: openCompatWindow },
        { separator: true },
        { label: "Shut Down", action: () => void quitApp("executor") },
      ]);
    },
  });
}

function createFrameless() {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry drops the record.
  let driver: ExecutorDriver | null = null;

  return {
    show(): void {
      if (!driver) {
        // detached canvas — no window; guest self-exit quits the pc app.
        // killApp (forceful): the guest is already gone, so tear down without
        // a graceful close prompt (and without racing quitApp's async close).
        driver = createExecutorDriver(null, { onGuestExit: () => killApp("executor") });
        void driver.boot().catch((err: unknown) => console.error("[executor] boot failed:", err));
        addTrayIcon();
      } else {
        // Relaunch while running: raise the Mac's windows.
        raiseMacWindows();
      }
    },
    hide(): void {
      /* the guest windows minimize/hide individually */
    },
    isVisible: (): boolean => !!driver,
    onQuit(): void {
      tray.remove(TRAY_ID);
      void driver?.teardown();
      driver = null;
    },
  };
}

function createFramed() {
  let driver: ExecutorDriver | null = null;

  const app = toolkitApp<{ driver: () => ExecutorDriver }>(
    {
      app: "executor",
      title: "Executor",
      singleton: true,
      // 640×480 Mac screen + 2px borders / 20px titlebar.
      width: 642,
      height: 502,
      noResize: true,
      noMaximize: true,
    },
    (chrome) => {
      const view = buildExecutorView(chrome);
      view.withHost((el) => {
        // Guest self-exit (Browser File ▸ Quit) tears the pc app down. See
        // createFrameless for why killApp rather than quitApp.
        driver = createExecutorDriver(el, { onGuestExit: () => killApp("executor") });
      });
      return { driver: () => driver! };
    },
    {
      onShow: (inst) => {
        addTrayIcon();
        void inst
          .driver()
          .boot()
          .catch((err: unknown) => {
            console.error("[executor] boot failed:", err);
          });
      },
    },
  );

  return {
    ...app,
    onQuit(): void {
      tray.remove(TRAY_ID);
      void driver?.teardown();
      driver = null;
      app.onQuit();
    },
  };
}

export function create() {
  return executorDecorations() === "frameless" ? createFrameless() : createFramed();
}
