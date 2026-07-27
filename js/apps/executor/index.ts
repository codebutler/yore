// Executor — classic Mac OS API reimplementation (Executor 2000, vendored
// under vendor/executor/). Per-instance: one engine per Mac app
// (docs/executor-per-instance-plan.md). The Start-menu "Executor" entry opens
// the HUB (hub-view.ts) — a Wine-catalog-style launcher (Installed Apps +
// Compatibility Database + the window-mode toggle). Launching a Mac app (from
// the hub or a Filer double-click) spawns its own engine instance, rendered by
// one of two decoration modes (settings.ts):
//
//   frameless (default) — ROOTLESS: the engine boots on a detached canvas and
//     every Mac window mounts as its own chromeless pc window
//     (rootless-window.ts); the menubar strip is the instance's primary window.
//   framed — the classic single 640×480 screen window; also the fallback for
//     software that draws straight to screen memory. Single-instance.
//
// index.ts stays lifecycle-only and DOM-free: every window handle is
// opaque, all DOM lives in executor-window.ts / rootless-window.ts (and the
// toolkit hub-view.ts).

import { mountToolkitWindow, onWindowClose } from "../../gui-app.ts";
import { quitApp, maybeQuit, openApp, getProc } from "../../app-registry.ts";
import { showWindowGroup } from "../../window-actions.ts";
import { confirmDialog } from "../../dialog.ts";
import { signal } from "../../../sdk/gui/toolkit.ts";
import type { HubApp } from "./hub-view.ts";
import { buildExecutorView } from "./view.ts";
import { createExecutorDriver, type ExecutorInstance } from "./executor-window.ts";
import {
  executorDecorations,
  setExecutorDecorations,
  executorPrefs,
  setExecutorPrefs,
  MAC_DIR,
  MAC_DISKS_DIR,
  type ExecutorDecorations,
  type ExecutorPrefs,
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

// Fold the raw MacBinary container at `path` into a classic-Mac record plan
// (macType/macCreator/finderFlags + resource fork) via the classic-mac VFS
// plugin, or null when the bytes aren't MacBinary or can't be read. Used when
// bringing an app into the Mac from a source that never went through ingest
// folding — a mounted ISO, a /Network peer share, a terminal-written .bin —
// where the record carries no Mac xattrs and a plain copy would land an
// unrecognized, unlaunchable file.
async function foldRawMacBinary(
  vfs: typeof import("../../vfs/index.ts"),
  path: string,
): Promise<{ record: object } | null> {
  try {
    const blob = await vfs.readBlob(path);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const { foldIngest } = await import("../../vfs/plugins/classic-mac/index.ts");
    return foldIngest(path.slice(path.lastIndexOf("/") + 1), bytes);
  } catch {
    return null;
  }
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

    // A raw MacBinary container that never went through ingest folding (an app
    // on a mounted ISO, a /Network peer, a terminal-written .bin) carries no
    // macType/forks on its record, so a plain move/copy lands an unrecognized
    // file the guest Finder can't launch — the "runs from anywhere" promise
    // silently failing for every non-folded source (#711). Fold it as we bring
    // it in: parse the MacBinary and write a real Mac record (macType +
    // resource fork). Disk images, already-folded records (macType present),
    // and non-MacBinary files fall through to the plain move/copy so their
    // stored bytes/forks ride along unchanged.
    const srcRec = (await vfs.stat(path).catch(() => null)) as { macType?: unknown } | null;
    const foldPlan =
      diskImage || (srcRec && typeof srcRec.macType === "string")
        ? null
        : await foldRawMacBinary(vfs, path);
    if (foldPlan) {
      const folded = foldPlan.record as { origName?: string };
      const finalName = await vfs.uniqueName(destDir, folded.origName || entry.name || "Untitled");
      dst = destDir + "/" + finalName;
      await vfs.write(dst, foldPlan.record);
      // "Move" semantics from a writable source: retire the original container
      // now that its content lives as a folded Mac record.
      if (movable) await vfs.moveToTrash(path).catch(() => {});
    } else {
      const finalName = await vfs.uniqueName(destDir, entry.name || "Untitled");
      dst = destDir + "/" + finalName;
      if (movable) await vfs.move(path, dst);
      else await vfs.copy(path, dst);
    }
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

// Switch frameless ↔ framed. While an engine is live this is a Mac restart
// (quit + relaunch under the new mode). With nothing running, just persist —
// the next launch() reads executorDecorations() live.
// Returns the mode that should show in the Settings Select (previous value
// if the user cancels a restart confirm).
async function switchDecorations(
  mode: ExecutorDecorations,
  opts?: { hasRunningEngine?: boolean },
): Promise<ExecutorDecorations> {
  const current = executorDecorations();
  if (mode === current) return mode;
  if (opts?.hasRunningEngine) {
    const ok = await confirmDialog(
      "Switching the window mode restarts the Mac. Unsaved work in Mac programs will be lost. Restart now?",
      { title: "Executor", okLabel: "Restart", cancelLabel: "Cancel" },
    );
    if (!ok) return current;
  }
  setExecutorDecorations(mode);
  if (!opts?.hasRunningEngine) return mode;
  await quitApp("executor");
  // quitApp resolves before the deferred teardown drops the record (it
  // waits out the window fade) — relaunching against the dying record
  // would just poke the old instance. Wait for the record to clear.
  for (let i = 0; i < 50 && getProc("executor"); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  void openApp("executor");
  return mode;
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

const FRAMED_KEY = "framed";

// The Executor manager (docs/executor-per-instance-plan.md). Front door for
// both window modes: the Start-menu launch opens the HUB (a Wine-style catalog
// window — Installed Apps + Compatibility DB), and launching from it (or a
// Filer double-click) spawns the app.
//   • Frameless (default): each Mac app is its OWN rootless engine instance
//     with its own taskbar entry (its menubar strip is the primary window).
//     Two apps = two engines side by side.
//   • Framed: the single 640×480 Mac screen in one window (single-instance —
//     the legacy fallback for software that draws straight to screen memory).
function createManager() {
  interface Instance {
    driver: ExecutorInstance;
  }
  // Read live — Settings can flip the mode while the hub is open with no
  // engine running; a create()-time capture would ignore that until relaunch.
  const isFrameless = (): boolean => executorDecorations() === "frameless";
  // Keyed by launch id: BROWSER_KEY for the fileless Browser instance, the
  // app's VFS path for a Filer launch (so relaunching focuses the running one
  // instead of spawning a duplicate), FRAMED_KEY for the lone framed Mac.
  const instances = new Map<string, Instance>();

  const idbfsDirFor = (key: string): string =>
    key === BROWSER_KEY || key === FRAMED_KEY
      ? "/home/web_user/.executor"
      : "/home/web_user/.executor-" + instanceToken(key);

  function onInstanceExit(key: string): void {
    const inst = instances.get(key);
    if (!inst) return;
    instances.delete(key);
    void inst.driver.teardown();
    // Last engine out: maybeQuit (not killApp) so an open hub window keeps
    // Executor alive (keepsRunning sees the hub) — the app only fully quits
    // when nothing, hub included, is left.
    if (instances.size === 0) maybeQuit("executor");
  }

  // Launch the app for `key`, or raise it if already running. Frameless:
  // a rootless per-instance engine — except screen-smashers (MacPaint), which
  // get a per-app framed 640×480 window so their 1-bit BufToScrn path survives.
  // Framed (global): the single Mac screen — one instance, so any launch
  // focuses the running Mac (it can't inject a second app, the same #638
  // in-guest limit) or cold-boots it with `startupApp`. Mode is read live
  // (`isFrameless`) so a Settings flip with no engine running takes effect.
  function launch(
    key: string,
    startupApp: string | null,
    appLabel: string,
    appIcon: string,
    macCreator?: string | null,
  ): void {
    if (!isFrameless()) {
      const running = instances.get(FRAMED_KEY);
      if (running) running.driver.raise();
      else
        void mountFramedInstance(FRAMED_KEY, startupApp, "Executor", "px-apple", "executor-framed");
      return;
    }
    const existing = instances.get(key);
    if (existing) {
      existing.driver.raise();
      return;
    }
    // Screen-smashers can't live in rootless's mandatory 32bpp PixMap —
    // mount a framed canvas for THIS app only; Geomys/Flynn stay rootless.
    if (needsFramedScreen(startupApp, appLabel, macCreator)) {
      void mountFramedInstance(
        key,
        startupApp,
        appLabel,
        appIcon,
        "executor-" + instanceToken(key),
      );
      return;
    }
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
    void driver.boot().catch((err: unknown) => {
      console.error("[executor] boot failed:", err);
      onInstanceExit(key);
    });
  }

  // MacPaint 1.x (creator MPNT) smashes the document into screenBits with
  // assembly that treats rowBytes as a 1-bit BitMap stride (and FatBits
  // hard-codes 64). Rootless forces --bpp 32, so screenBits.rowBytes has
  // the PixMap 0x8000 flag set → MULU/ADD walks off the wasm heap on
  // Continue. Detect by path/label (bundled seed) or creator (user drop).
  function needsFramedScreen(
    startupApp: string | null,
    appLabel: string,
    macCreator?: string | null,
  ): boolean {
    if (!startupApp) return false;
    if (macCreator === "MPNT") return true;
    const base = startupApp.slice(startupApp.lastIndexOf("/") + 1);
    return base === "MacPaint" || appLabel === "MacPaint";
  }

  // Framed: mount a 640×480 Mac-screen window and boot the engine into its
  // canvas body (host != null → the driver renders framed, not rootless).
  // Used for (a) the global framed decoration mode (key=FRAMED_KEY) and
  // (b) per-app framed overrides under frameless (MacPaint).
  async function mountFramedInstance(
    key: string,
    startupApp: string | null,
    appLabel: string,
    appIcon: string,
    group: string,
  ): Promise<void> {
    let driver: ExecutorInstance | null = null;
    const { win } = await mountToolkitWindow(
      {
        app: "executor",
        title: key === FRAMED_KEY ? "Executor" : appLabel,
        label: appLabel,
        // 640×480 Mac screen + 2px borders / 20px titlebar.
        width: 642,
        height: 502,
        noResize: true,
        noMaximize: true,
        group,
        groupLead: true,
      },
      (chrome) => {
        const view = buildExecutorView(chrome);
        view.withHost((el) => {
          driver = createExecutorDriver(el, {
            onGuestExit: () => onInstanceExit(key),
            startupApp: () => startupApp,
            instanceKey: key,
            group,
            appLabel,
            appIcon,
            idbfsDir: idbfsDirFor(key),
          });
        });
        return null;
      },
    );
    if (!driver) return;
    instances.set(key, { driver });
    onWindowClose(win, () => onInstanceExit(key));
    void (driver as ExecutorInstance).boot().catch((err: unknown) => {
      console.error("[executor] boot failed:", err);
      onInstanceExit(key);
    });
  }

  // ── The "Executor" hub window (the Start-menu launch target) ──
  // A single window like Wine's catalog: Installed Apps + Compatibility DB +
  // Settings (upstream CLI shortlist + window mode). The in-flight promise
  // IS the singleton cache (CLAUDE.md's concurrency-safe hand-cache); it
  // clears on close so the next open remounts.
  let hubWin: Promise<{ win: unknown }> | null = null;

  type VfsMod = typeof import("../../vfs/index.ts");

  // Seed the bundled classic Mac apps (vendor/executor/apps/*.bin) into the
  // Mac folder ONE TIME each, so the hub's Installed Apps list offers real
  // apps next to the Browser out of the box. One-shot by per-app localStorage
  // flag: deleting an app deletes it — that seed never resurrects. Adding a
  // new bundled app just needs a new row here (and its own seed key) so
  // existing installs still pick it up once.
  //
  //   TeachText — Apple's System 6 editor (from vendor/minivmac/System-6.0.8.dsk)
  //   Flynn     — Telnet/Finger client (https://github.com/ecliptik/flynn);
  //               the showcase for Executor's MacTCP `.IPP` veneer (#711)
  //   MacPaint  — Bill Atkinson's bitmap editor (CHM / Gryphel 1.3 rebuild)
  //   Geomys    — Gopher browser (https://github.com/ecliptik/geomys); another
  //               MacTCP showcase next to Flynn
  const BUNDLED_APPS: { name: string; bin: string; seedKey: string }[] = [
    {
      name: "TeachText",
      bin: "TeachText.bin",
      // Legacy key from the TeachText-only seed — keep reading it so installs
      // that already got TeachText don't get a second copy under a new key.
      seedKey: "cb.executor.defaultAppsSeeded",
    },
    { name: "Flynn", bin: "Flynn.bin", seedKey: "cb.executor.seed.Flynn" },
    { name: "MacPaint", bin: "MacPaint.bin", seedKey: "cb.executor.seed.MacPaint" },
    { name: "Geomys", bin: "Geomys.bin", seedKey: "cb.executor.seed.Geomys" },
  ];
  // localStorage via a structural cast — same DOM-free posture as settings.ts
  // (the no-DOM gate's webworker lib has no localStorage on globalThis).
  type MaybeStorage = {
    localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  };
  async function seedOneApp(
    vfs: VfsMod,
    ls: NonNullable<MaybeStorage["localStorage"]> | undefined,
    app: (typeof BUNDLED_APPS)[number],
  ): Promise<void> {
    try {
      if (ls?.getItem(app.seedKey) === "1") return;
    } catch {
      return; // storage disabled — skip rather than re-seed every open
    }
    try {
      const dst = MAC_DIR + "/" + app.name;
      if (!(await vfs.stat(dst).catch(() => null))) {
        const url = new URL(`../../../vendor/executor/apps/${app.bin}`, import.meta.url);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`fetch ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const { foldIngest } = await import("../../vfs/plugins/classic-mac/index.ts");
        const plan = foldIngest(app.name, bytes);
        if (!plan) throw new Error("not MacBinary");
        for (const dir of ["/Home/Library", MAC_DIR]) await vfs.mkdir(dir).catch(() => {});
        await vfs.write(dst, plan.record);
      }
      ls?.setItem(app.seedKey, "1");
    } catch (e) {
      console.warn(`[executor] ${app.name} seed failed:`, e);
    }
  }
  async function seedDefaultApps(vfs: VfsMod): Promise<void> {
    const ls = (globalThis as MaybeStorage).localStorage;
    for (const app of BUNDLED_APPS) await seedOneApp(vfs, ls, app);
  }

  async function scanApps(vfs: VfsMod): Promise<HubApp[]> {
    const out: HubApp[] = [
      { key: BROWSER_KEY, name: "Browser", icon: "px-apple", startupApp: null },
    ];
    const kids = await vfs.list(MAC_DIR).catch(() => []);
    const apps: { path: string; name: string }[] = [];
    for (const k of kids) {
      if (k.type === "file" && k.macType === "APPL" && k.path) {
        apps.push({ path: k.path, name: k.name || appNameFromPath(k.path) });
      }
    }
    const icons = await Promise.all(apps.map((a) => iconForApp(a.path)));
    apps.forEach((a, i) =>
      out.push({ key: a.path, name: a.name, icon: icons[i], startupApp: a.path }),
    );
    return out;
  }

  async function mountHub(): Promise<{ win: unknown }> {
    const [{ loadCompatDb }, { buildExecutorHubView }, vfs] = await Promise.all([
      import("./compat-store.ts"),
      import("./hub-view.ts"),
      import("../../vfs/index.ts"),
    ]);
    const compatEntries = await loadCompatDb();
    await seedDefaultApps(vfs);
    const apps = signal<HubApp[]>(await scanApps(vfs));
    // Keep the list live as Mac apps arrive/leave under /Home/Library/Mac.
    const unsub = vfs.subscribe(MAC_DIR + "/", () => {
      void scanApps(vfs).then((a) => apps.set(a));
    });
    const { win } = await mountToolkitWindow(
      {
        app: "executor",
        title: "Executor",
        width: 720,
        height: 520,
        minWidth: 480,
        minHeight: 340,
      },
      (chrome) =>
        buildExecutorHubView(chrome, {
          apps,
          onLaunch: (a) => launch(a.key, a.startupApp, a.name, a.icon),
          compatEntries,
          decorations: executorDecorations(),
          prefs: executorPrefs(),
          onPrefs: (patch: Partial<ExecutorPrefs>) => {
            setExecutorPrefs(patch);
          },
          onSwitchMode: (mode) => switchDecorations(mode, { hasRunningEngine: instances.size > 0 }),
        }),
    );
    onWindowClose(win, () => {
      hubWin = null;
      unsub();
    });
    return { win };
  }

  function openHub(): void {
    const cached = hubWin;
    if (cached) {
      void cached.then(({ win }) => showWindowGroup(win));
      return;
    }
    hubWin = mountHub().catch((err: unknown) => {
      hubWin = null;
      console.error("[executor] hub failed to open:", err);
      throw err;
    });
  }

  async function openFileImpl(entry: object): Promise<void> {
    // Run-from-anywhere (#660): a classic APPLICATION living OUTSIDE the Mac
    // folder runs IN PLACE. The guest sees the WHOLE pc VFS at /pc (one root
    // mount — see executor-window.ts), so any path is directly launchable; no
    // extra mount, no forced copy/move into the Mac disk. (Documents + disk
    // images still take the organize-into-Mac path below, and "Move to Mac"
    // stays available as an explicit choice.)
    const e = entry as { path?: string; name?: string };
    const path = e?.path;
    const inside = !path || path === MAC_DIR || path.startsWith(MAC_DIR + "/");
    if (path && !inside) {
      const vfs = await import("../../vfs/index.ts");
      const rec = await vfs.stat(path).catch(() => null);
      if (rec && (rec as { macType?: string }).macType === "APPL") {
        const appIcon = await iconForApp(path);
        const name = appNameFromPath(path);
        const creator = (rec as { macCreator?: string }).macCreator;
        // The instance key is the source path (dedup); startupApp is the VFS
        // path (the driver translates it onto the /pc root mount). Creator
        // catches renamed MacPaint drops (MPNT) that the basename check misses.
        launch(path, path, name, appIcon, creator);
        return;
      }
    }

    let result: PlaceResult;
    try {
      result = await bringFileToMac(entry as Parameters<typeof bringFileToMac>[0]);
    } catch (err) {
      console.warn("[executor] openFile move failed:", err);
      const { alertDialog } = await import("../../dialog.ts");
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
      launch(BROWSER_KEY, null, "Browser", "px-apple");
    }
  }

  return {
    // Start-menu launch opens the Executor hub (the launcher window), NOT an
    // engine — pick what to run from Installed Apps, or tweak engine prefs
    // under Settings.
    show(): void {
      openHub();
    },
    hide(): void {
      /* per-instance windows minimize/hide individually */
    },
    isVisible: (): boolean => instances.size > 0,
    openFile: openFileImpl,
    onQuit(): void {
      for (const inst of instances.values()) void inst.driver.teardown();
      instances.clear();
    },
  };
}

export function create() {
  // One manager for both window modes (it reads the mode internally). Frameless
  // spawns per-instance rootless engines; framed mounts the single Mac screen.
  // See docs/executor-per-instance-plan.md.
  return createManager();
}
