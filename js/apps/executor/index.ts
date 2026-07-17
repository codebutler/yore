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
import {
  createExecutorDriver,
  type ExecutorDriver,
  type ExecutorInstance,
} from "./executor-window.ts";
import {
  executorDecorations,
  setExecutorDecorations,
  MAC_DIR,
  MAC_DISKS_DIR,
  type ExecutorDecorations,
} from "./settings.ts";

// ── openFile: bring a classic Mac file to the Mac, then run it ──
// The classic-mac VFS plugin routes Mac software here (folded records'
// creator, detection openWith — see js/vfs/plugins.js). A file already in
// the Mac folder just boots/raises the Mac. Anything else gets a prompt to
// MOVE it in (one record — type/creator + forks.rsrc ride the move; move,
// not copy, so there's no diverging duplicate). Disk images land in Disks/
// (where the MacVolumes scan mounts them); read-only sources (mounted
// ISOs, network peers) fall back to copy since a move is impossible there.
//
// Auto-launch (issue #638): once the file is in place, if it's a classic
// APPLICATION and Executor is cold-booting, hand its path to the driver as a
// startup app so the Mac boots straight into it (the "double-click means run"
// half of the Finder illusion) instead of dropping the user at the Browser.
// v1 is APPL-only — documents (and disk images) boot to the Browser as
// before; launching a document via its creator app is a follow-up. A Mac
// that's ALREADY running can't be told to open the file in-guest yet (that
// needs an engine-side pending-launch hook — a further follow-up on this
// ticket); the file is still delivered live via the mirror, so the user
// opens it from the Browser.

function isDiskImage(entry: { origName?: string; name?: string }): boolean {
  return /\.(img|dsk|hfv)$/i.test(String(entry.origName || entry.name || ""));
}

interface PlaceResult {
  /** false = the user cancelled the move/copy prompt (don't boot). */
  placed: boolean;
  /** VFS path (under MAC_DIR) of a classic application to auto-launch, or
   *  null when the placed entry isn't an APPL (document / disk image). */
  startupApp: string | null;
}

async function bringFileToMac(entry: {
  path?: string;
  name?: string;
  label?: string;
  origName?: string;
}): Promise<PlaceResult> {
  const path = entry?.path;
  if (!path) return { placed: true, startupApp: null }; // nothing to place — just boot

  const vfs = await import("../../vfs/index.ts");
  const diskImage = isDiskImage(entry);
  const inside = path === MAC_DIR || path.startsWith(MAC_DIR + "/");

  let dst = path;
  if (!inside) {
    const destDir = diskImage ? MAC_DISKS_DIR : MAC_DIR;
    const movable = vfs.isWritablePath(path) && !vfs.isUserReadOnly(path);
    const displayName = entry.label || entry.name || "this file";
    const ok = await confirmDialog(
      movable
        ? `Move “${displayName}” into the Mac and open it there?`
        : `Copy “${displayName}” into the Mac and open it there?`,
      { title: "Executor", okLabel: movable ? "Move" : "Copy", cancelLabel: "Cancel" },
    );
    if (!ok) return { placed: false, startupApp: null };

    // mkdir has no -p; walk the segments (mkdir returns the existing
    // folder when it's already there, so re-running is a no-op).
    const chain = ["/Home/Library", MAC_DIR];
    if (destDir !== MAC_DIR) chain.push(destDir);
    for (const dir of chain) await vfs.mkdir(dir).catch(() => {});
    const finalName = await vfs.uniqueName(destDir, entry.name || "Untitled");
    dst = destDir + "/" + finalName;
    if (movable) await vfs.move(path, dst);
    else await vfs.copy(path, dst);
  }

  // Auto-launch only classic applications (v1 APPL-only). Read the placed
  // record's Mac type/creator xattrs (macType is stamped by the classic-mac
  // plugin) — a document boots to the Browser, a disk image just mounts.
  let startupApp: string | null = null;
  if (!diskImage) {
    const rec = await vfs.stat(dst).catch(() => null);
    if (rec && rec.macType === "APPL") startupApp = dst;
  }
  return { placed: true, startupApp };
}

// Build the app's `openFile` handler. `booted` reports whether the Mac is
// already running (so a startup app only latches on a cold boot), and
// `setStartupApp` stashes the pending launch for the driver to read at boot.
function makeOpenFile(booted: () => boolean, setStartupApp: (p: string | null) => void) {
  return async function openFile(entry: object): Promise<void> {
    let result: PlaceResult;
    try {
      result = await bringFileToMac(entry as Parameters<typeof bringFileToMac>[0]);
    } catch (err) {
      console.warn("[executor] openFile move failed:", err);
      const { alertDialog } = await import("../../dialog.ts");
      await alertDialog("Couldn’t move the file into the Mac.", { title: "Executor" });
      return;
    }
    if (!result.placed) return; // user cancelled — don't boot
    // Only a cold boot can auto-launch: latch the startup app so this boot's
    // driver runs it. If the Mac is already up, we can't inject an open yet.
    if (result.startupApp && !booted()) setStartupApp(result.startupApp);
    openApp("executor");
  };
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

// Sanitize a launch key into an ASCII token safe for the window `group`
// attribute (taskbar/CSS selectors) and the guest IDBFS path.
function instanceToken(key: string): string {
  return key.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

function appNameFromPath(p: string): string {
  const base = p.slice(p.lastIndexOf("/") + 1);
  return base || "Mac";
}

// Best-effort real Mac app icon for the taskbar entry: the classic-mac plugin
// extracts the APPL's own icon (mac-icons.ts) through the shared detection
// channel. Falls back to the Apple glyph when there's no icon or detection
// fails — the verified launch path never depends on this.
async function iconForApp(appVfsPath: string): Promise<string> {
  try {
    const [{ detectEntry }, vfs] = await Promise.all([
      import("../../type-detect.ts"),
      import("../../vfs/index.ts"),
    ]);
    const rec = await vfs.stat(appVfsPath).catch(() => null);
    const det = rec ? await detectEntry(rec) : null;
    const icon = det?.icon;
    if (typeof icon === "string") return icon;
    if (icon && typeof icon === "object" && typeof icon.fileImg === "string") return icon.fileImg;
  } catch (err) {
    console.warn("[executor] app icon lookup failed:", err);
  }
  return "px-apple";
}

const BROWSER_KEY = "browser";

// Frameless (rootless): the per-instance manager (docs/executor-per-instance-
// plan.md). Each running Mac app is its OWN Executor engine instance with one
// taskbar entry (its menubar strip is the primary window). The Browser is just
// another Mac app — a Start-menu launch runs a Browser instance; a Filer
// double-click runs that app with NO Browser (the #638 startup-app path, now
// per instance). Two apps = two engines side by side.
function createFramelessManager() {
  interface Instance {
    driver: ExecutorInstance;
  }
  // Keyed by launch id: BROWSER_KEY for the fileless Browser instance, the
  // app's VFS path for a Filer launch (so relaunching focuses the running one
  // instead of spawning a duplicate).
  const instances = new Map<string, Instance>();

  const idbfsDirFor = (key: string): string =>
    key === BROWSER_KEY
      ? "/home/web_user/.executor"
      : "/home/web_user/.executor-" + instanceToken(key);

  function onInstanceExit(key: string): void {
    const inst = instances.get(key);
    if (!inst) return;
    instances.delete(key);
    void inst.driver.teardown();
    // Last app out shuts Executor down (drops the tray + registry record).
    if (instances.size === 0) killApp("executor");
  }

  // Spawn the instance for `key`, or raise it if already running.
  function launch(key: string, startupApp: string | null, appLabel: string, appIcon: string): void {
    const existing = instances.get(key);
    if (existing) {
      existing.driver.raise();
      return;
    }
    const wasEmpty = instances.size === 0;
    const driver = createExecutorDriver(null, {
      onGuestExit: () => onInstanceExit(key),
      startupApp: () => startupApp,
      instanceKey: key,
      group: "executor-" + instanceToken(key),
      appLabel,
      appIcon,
      idbfsDir: idbfsDirFor(key),
    });
    instances.set(key, { driver });
    if (wasEmpty) addTrayIcon();
    void driver.boot().catch((err: unknown) => {
      console.error("[executor] boot failed:", err);
      onInstanceExit(key);
    });
  }

  async function openFileImpl(entry: object): Promise<void> {
    let result: PlaceResult;
    try {
      result = await bringFileToMac(entry as Parameters<typeof bringFileToMac>[0]);
    } catch (err) {
      console.warn("[executor] openFile move failed:", err);
      const { alertDialog } = await import("../../dialog.js");
      await alertDialog("Couldn’t move the file into the Mac.", { title: "Executor" });
      return;
    }
    if (!result.placed) return; // user cancelled
    if (result.startupApp) {
      // A classic application → its own instance (dedup by path), labelled +
      // iconned with the app's own name/icon.
      const appIcon = await iconForApp(result.startupApp);
      launch(result.startupApp, result.startupApp, appNameFromPath(result.startupApp), appIcon);
    } else {
      // A document / disk image → the Browser (opened from there for now).
      launch(BROWSER_KEY, null, "Executor", "px-apple");
    }
  }

  return {
    // Start-menu launch: the Browser is just another Mac app.
    show(): void {
      launch(BROWSER_KEY, null, "Executor", "px-apple");
    },
    hide(): void {
      /* per-instance windows minimize/hide individually */
    },
    isVisible: (): boolean => instances.size > 0,
    openFile: openFileImpl,
    onQuit(): void {
      tray.remove(TRAY_ID);
      for (const inst of instances.values()) void inst.driver.teardown();
      instances.clear();
    },
  };
}

function createFramed() {
  let driver: ExecutorDriver | null = null;
  // A double-clicked APPL to launch as the startup app on the next cold boot
  // (issue #638). Read + cleared once by the driver at boot.
  let pendingApp: string | null = null;
  const takeStartupApp = (): string | null => {
    const a = pendingApp;
    pendingApp = null;
    return a;
  };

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
        driver = createExecutorDriver(el, {
          onGuestExit: () => killApp("executor"),
          startupApp: takeStartupApp,
        });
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
    openFile: makeOpenFile(
      () => !!driver,
      (p) => {
        pendingApp = p;
      },
    ),
    onQuit(): void {
      tray.remove(TRAY_ID);
      void driver?.teardown();
      driver = null;
      app.onQuit();
    },
  };
}

export function create() {
  // Frameless (default) runs the per-instance manager — one engine per Mac
  // app. Framed (the single 640×480 Mac screen) stays a single shared instance:
  // two whole Mac *screens* would be nonsensical, so per-instance is a
  // frameless-only model. See docs/executor-per-instance-plan.md.
  return executorDecorations() === "frameless" ? createFramelessManager() : createFramed();
}
