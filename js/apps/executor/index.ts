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
import { appWindows, quitApp, killApp, openApp, getProc } from "../../app-registry.js";
import { showWindowGroup } from "../../window-actions.js";
import * as tray from "../../taskbar/tray.js";
import { openContextMenu } from "../../../sdk/gui/menu.ts";
import { confirmDialog } from "../../dialog.js";
import { buildExecutorView } from "./view.ts";
import { createExecutorDriver, type ExecutorDriver } from "./executor-window.ts";
import {
  executorDecorations,
  setExecutorDecorations,
  MAC_DIR,
  MAC_DISKS_DIR,
  type ExecutorDecorations,
} from "./settings.ts";

// ── openFile: bring a classic Mac file to the Mac ──
// The classic-mac VFS plugin routes Mac software here (folded records'
// creator, detection openWith — see js/vfs/plugins.js). A file already in
// the Mac folder just boots/raises the Mac. Anything else gets a prompt to
// MOVE it in (one record — type/creator + forks.rsrc ride the move; move,
// not copy, so there's no diverging duplicate). Disk images land in Disks/
// (where the MacVolumes scan mounts them); read-only sources (mounted
// ISOs, network peers) fall back to copy since a move is impossible there.
// No in-guest auto-launch (issue #638) — the user opens it from the
// Browser once the Mac is up.

function isDiskImage(entry: { origName?: string; name?: string }): boolean {
  return /\.(img|dsk|hfv)$/i.test(String(entry.origName || entry.name || ""));
}

async function bringFileToMac(entry: {
  path?: string;
  name?: string;
  label?: string;
  origName?: string;
}): Promise<boolean> {
  const path = entry?.path;
  if (!path) return true; // nothing to place — just launch
  if (path === MAC_DIR || path.startsWith(MAC_DIR + "/")) return true; // already inside

  const vfs = await import("../../vfs/index.js");
  const destDir = isDiskImage(entry) ? MAC_DISKS_DIR : MAC_DIR;
  const movable = vfs.isWritablePath(path) && !vfs.isUserReadOnly(path);
  const displayName = entry.label || entry.name || "this file";
  const ok = await confirmDialog(
    movable
      ? `Move “${displayName}” into the Mac and open it there?`
      : `Copy “${displayName}” into the Mac and open it there?`,
    { title: "Executor", okLabel: movable ? "Move" : "Copy", cancelLabel: "Cancel" },
  );
  if (!ok) return false;

  // mkdir has no -p; walk the segments (mkdir returns the existing
  // folder when it's already there, so re-running is a no-op).
  const chain = ["/Home/Library", MAC_DIR];
  if (destDir !== MAC_DIR) chain.push(destDir);
  for (const dir of chain) await vfs.mkdir(dir).catch(() => {});
  const finalName = await vfs.uniqueName(destDir, entry.name || "Untitled");
  const dst = destDir + "/" + finalName;
  if (movable) await vfs.move(path, dst);
  else await vfs.copy(path, dst);
  return true;
}

async function openMacFile(entry: object): Promise<void> {
  let placed = false;
  try {
    placed = await bringFileToMac(entry as Parameters<typeof bringFileToMac>[0]);
  } catch (err) {
    console.warn("[executor] openFile move failed:", err);
    const { alertDialog } = await import("../../dialog.js");
    await alertDialog("Couldn’t move the file into the Mac.", { title: "Executor" });
    return;
  }
  if (!placed) return; // user cancelled — don't boot
  openApp("executor");
}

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
    openFile: openMacFile,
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
    openFile: openMacFile,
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
