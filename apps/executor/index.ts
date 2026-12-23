// Executor — classic Mac OS API reimplementation (Executor 2000, vendored
// under vendor/executor/). Per-instance: one engine per Mac app
// (docs/executor-per-instance-plan.md). The Start-menu "Executor" entry opens
// the HUB (hub-view.ts) — a Wine-catalog-style launcher (Applications +
// Compatibility Database + the window-mode toggle). Launching a Mac app (from
// the hub or a Filer double-click) spawns its own engine instance, rendered by
// one of two decoration modes (settings.ts):
//
//   frameless (default) — ROOTLESS: the engine boots on a detached canvas and
//     every Mac window mounts as its own chromeless Yore window
//     (rootless-window.ts); the menubar strip is the instance's primary window.
//   framed — the classic single 640×480 screen window; also the fallback for
//     software that draws straight to screen memory. Single-instance.
//
// index.ts stays lifecycle-only and DOM-free: every window handle is
// opaque, all DOM lives in executor-window.ts / rootless-window.ts (and the
// toolkit hub-view.ts).

import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { quitApp, maybeQuit, openApp, getProc } from "../../sdk/system/apps.ts";
import { showWindowGroup } from "../../sdk/system/windows.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import { signal } from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type * as VfsModule from "../../sdk/system/files.ts";
import { writeImportedRecord } from "../../sdk/system/files/import.ts";
import type { HubApp } from "./hub-view.ts";
import { buildExecutorView } from "./view.ts";
import { createExecutorDriver, type ExecutorInstance } from "./executor-window.ts";
import type { MacRecord } from "./mac-volume-backing.ts";
import { createMacGate, type MacGate, type MacStart } from "./may-start.ts";
import {
  executorDecorations,
  setExecutorDecorations,
  executorPrefs,
  setExecutorPrefs,
  executorDataDir,
  macDir,
  macDisksDir,
  type ExecutorDecorations,
  type ExecutorPrefs,
} from "./settings.ts";
import { readLocalStorageResult, writeLocalStorage } from "../../sdk/system/prefs/storage.ts";

// ── openFile: bring a classic Mac file to the Mac, then run it ──
// The classic-mac VFS plugin routes Mac software here (folded records'
// creator, detection openWith — see sdk/system/files/plugins.ts). A file already in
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

const isDiskImage = (name: string): boolean => /\.(img|dsk|hfv)$/i.test(name);

interface PlaceResult {
  /** false = the user cancelled the move/copy prompt (don't boot). */
  placed: boolean;
  /** VFS path (under macDir()) of a classic application to auto-launch, or
   *  null when the placed entry isn't an APPL (document / disk image). */
  startupApp: string | null;
}

// Fold the raw MacBinary container at `path` into a classic-Mac record plan
// (macType/macCreator/finderFlags + resource fork) via the classic-mac VFS
// plugin, or null when the bytes aren't MacBinary or can't be read. Used when
// bringing an app into the Mac from a source that never went through ingest
// folding — a mounted ISO, a /Neighbors peer share, a terminal-written .bin —
// where the record carries no Mac xattrs and a plain copy would land an
// unrecognized, unlaunchable file.
async function foldRawMacBinary(vfs: typeof VfsModule, path: string) {
  try {
    const blob = await vfs.readBlob(path);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const { foldIngest } = await import("../../sdk/system/files/classic-mac.ts");
    return foldIngest(path.slice(path.lastIndexOf("/") + 1), bytes);
  } catch {
    return null;
  }
}

async function bringFileToMac(
  entry:
    | {
        path?: string;
        name?: string;
        label?: string;
        origName?: string;
      }
    | null
    | undefined,
): Promise<PlaceResult> {
  if (!entry?.path) return { placed: true, startupApp: null }; // nothing to place — just boot
  const path = entry.path;

  const vfs = await import("../../sdk/system/files.ts");
  const diskImage = isDiskImage(entry.origName || entry.name || "");
  const inside = path === macDir() || path.startsWith(macDir() + "/");

  let dst = path;
  if (!inside) {
    const destDir = diskImage ? macDisksDir() : macDir();
    const movable = vfs.isWritablePath(path) && !vfs.isUserReadOnly(path);
    const displayName = entry.label || entry.name || "this file";
    // Screen modal on purpose: this runs on an open-file intent that can come
    // from Filer or the desktop, before Executor has a window of its own.
    const ok = await confirmDialog(
      `${movable ? "Move" : "Copy"} “${displayName}” into the Mac and open it there? ` +
        (diskImage
          ? "The programs on it can use everything on the Mac disk, and nothing else of yours."
          : "The programs you start in the Mac’s Browser can read and change it there."),
      { title: "Executor", okLabel: movable ? "Move" : "Copy", cancelLabel: "Cancel" },
    );
    if (!ok) return { placed: false, startupApp: null };

    // mkdir has no -p; walk the segments (mkdir returns the existing
    // folder when it's already there, so re-running is a no-op).
    const chain = [executorDataDir(), macDir()];
    if (destDir !== macDir()) chain.push(destDir);
    for (const dir of chain) await vfs.mkdir(dir).catch(() => {});

    // A raw MacBinary container that never went through ingest folding (an app
    // on a mounted ISO, a /Neighbors peer, a terminal-written .bin) carries no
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
      const folded = foldPlan.record;
      const finalName = await vfs.uniqueName(destDir, folded.origName || entry.name || "Untitled");
      dst = destDir + "/" + finalName;
      await writeImportedRecord(dst, foldPlan.record);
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
  opts?: { hasRunningEngine?: boolean; from?: Window | null },
): Promise<ExecutorDecorations> {
  const current = executorDecorations();
  if (mode === current) return mode;
  if (opts?.hasRunningEngine) {
    // Raised from the hub window's Settings — a sheet on that window.
    const ok = await confirmDialog(
      "Switching the window mode restarts the Mac. Unsaved work in Mac programs will be lost. Restart now?",
      { parent: opts.from ?? null, title: "Executor", okLabel: "Restart", cancelLabel: "Cancel" },
    );
    if (!ok) return current;
  }
  setExecutorDecorations(mode);
  if (!opts?.hasRunningEngine) return mode;
  await quitApp("executor");
  // quitApp resolves before the deferred teardown drops the record (it
  // waits out the window fade) — relaunching against the dying record
  // would just poke the old instance. Wait for the record to clear.
  for (let i = 0; i < 50 && Boolean(getProc("executor")); i++) {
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
      import("../../sdk/system/files/detect.ts"),
      import("../../sdk/system/files.ts"),
    ]);
    const rec = await vfs.stat(appVfsPath).catch(() => null);
    const det = rec ? await detectEntry(rec) : null;
    const icon = det?.icon;
    if (typeof icon === "string") return icon;
    if (icon && typeof icon === "object" && typeof icon.fileImg === "string") return icon.fileImg;
  } catch (err) {
    console.warn("[executor] app icon lookup failed:", err);
  }
  return "px-apple-finder";
}

const BROWSER_KEY = "browser";
const BROWSER_ICON = new URL("./icons/Browser.png", import.meta.url).href;

const FRAMED_KEY = "framed";

// The Executor manager (docs/executor-per-instance-plan.md). Front door for
// both window modes: the Start-menu launch opens the HUB (a Wine-style catalog
// window — Applications + Compatibility DB), and launching from it (or a
// Filer double-click) spawns the app.
//   • Frameless (default): each Mac app is its OWN rootless engine instance
//     with its own taskbar entry (its menubar strip is the primary window).
//     Two apps = two engines side by side.
//   • Framed: the single 640×480 Mac screen in one window (single-instance —
//     the legacy fallback for software that draws straight to screen memory).
function createManager() {
  interface Instance {
    driver: ExecutorInstance;
    /** What it was started with: BROWSER_KEY, or the program's file. */
    program: string;
  }
  // Read live — Settings can flip the mode while the hub is open with no
  // engine running; a create()-time capture would ignore that until relaunch.
  const isFrameless = (): boolean => executorDecorations() === "frameless";
  // Keyed by whose System Folder it uses (two Macs never share one):
  // BROWSER_KEY for the Browser, a MacStart's profile for a program, and
  // FRAMED_KEY for the lone framed Mac.
  const instances = new Map<string, Instance>();

  // Where an engine keeps its System Folder and preferences. No Mac starts
  // from what another program, or the same with less access, left there.
  const idbfsDirFor = ({ profile }: MacStart): string =>
    "/home/web_user/.executor" + (profile ? `-${profile}` : "");

  // Engines that are off, still storing what they wrote.
  const ending = new Set<Promise<void>>();

  function onInstanceExit(key: string): void {
    const inst = instances.get(key);
    if (!inst) return;
    instances.delete(key);
    const ended = inst.driver.teardown().finally(() => ending.delete(ended));
    ending.add(ended);
    // Last engine out: maybeQuit (not killApp) so an open hub window keeps
    // Executor alive (keepsRunning sees the hub) — the app only fully quits
    // when nothing, hub included, is left.
    if (instances.size === 0) maybeQuit("executor");
  }

  // Launch the app for `key`, or raise it if already running. Frameless:
  // a rootless per-instance engine. Framed (global): the single Mac screen —
  // one instance, so any launch focuses the running Mac (it can't inject a
  // second app, the same #638 in-guest limit) or cold-boots it with
  // `startupApp`. Mode is read live (`isFrameless`) so a Settings flip with
  // no engine running takes effect.
  // A program that did not come with Yore is asked about first (may-start.ts);
  // null is the Browser.
  async function launch(
    key: string,
    program: string | null,
    appLabel: string,
    appIcon: string,
  ): Promise<void> {
    if (raise(key)) return;
    await Promise.all(ending);
    const gate = await macGate();
    let start: MacStart | null;
    try {
      start = program ? await gate.mayStart(program) : gate.browser();
    } catch (error) {
      await alertDialog(error instanceof Error ? error.message : String(error), {
        title: "Executor",
      });
      return;
    }
    if (start) await run(key, start, appLabel, appIcon);
  }

  /** Brings a running Mac to the front, by its key or what it was started with. */
  function raise(key: string): boolean {
    const running = isFrameless()
      ? (instances.get(key) ?? [...instances.values()].find(({ program }) => program === key))
      : instances.get(FRAMED_KEY);
    running?.driver.raise();
    return running !== undefined;
  }

  async function run(
    program: string,
    start: MacStart,
    appLabel: string,
    appIcon: string,
  ): Promise<void> {
    const key = start.profile ?? program;
    // Started meanwhile by a second double-click.
    if (raise(key)) return;
    if (!isFrameless()) {
      await mountFramedInstance(program, start);
      return;
    }
    const driver = createExecutorDriver(null, {
      onGuestExit: () => {
        onInstanceExit(key);
      },
      start,
      appBpp: () => bundledAppBpp(start.path),
      instanceKey: key,
      group: "executor-" + instanceToken(key),
      appLabel,
      appIcon,
      idbfsDir: idbfsDirFor(start),
    });
    instances.set(key, { driver, program });
    void driver.boot().catch((err: unknown) => {
      console.error("[executor] boot failed:", err);
      onInstanceExit(key);
    });
  }

  // Framed: mount the single 640×480 Mac-screen window and boot the engine
  // into its canvas body (host != null → the driver renders framed, not
  // rootless). One instance; closing the window or a guest quit tears it down.
  async function mountFramedInstance(program: string, start: MacStart): Promise<void> {
    let driver: ExecutorInstance | null = null;
    const readDriver = () => driver;
    const { win } = await mountToolkitWindow(
      {
        app: "executor",
        title: "Executor",
        // 640×480 Mac screen + 2px borders / 20px titlebar.
        width: 642,
        height: 502,
        noResize: true,
        noMaximize: true,
        group: "executor-framed",
        groupLead: true,
      },
      (window) => {
        const view = buildExecutorView(window);
        driver = createExecutorDriver(view.host, {
          onGuestExit: () => {
            onInstanceExit(FRAMED_KEY);
          },
          start,
          instanceKey: FRAMED_KEY,
          group: "executor-framed",
          appLabel: "Executor",
          appIcon: BROWSER_ICON,
          idbfsDir: idbfsDirFor(start),
        });
        return null;
      },
    );
    const readyDriver = readDriver();
    if (!readyDriver) return;
    instances.set(FRAMED_KEY, { driver: readyDriver, program });
    win.onUnload(() => {
      onInstanceExit(FRAMED_KEY);
    });
    void readyDriver.boot().catch((err: unknown) => {
      console.error("[executor] boot failed:", err);
      onInstanceExit(FRAMED_KEY);
    });
  }

  // ── The "Executor" hub window (the Start-menu launch target) ──
  // A single window like Wine's catalog: Applications + Compatibility DB +
  // Settings (upstream CLI shortlist + window mode). The in-flight promise
  // IS the singleton cache (CLAUDE.md's concurrency-safe hand-cache); it
  // clears on close so the next open remounts.
  let hubWin: Promise<{ win: Window }> | null = null;

  type VfsMod = typeof VfsModule;

  // Seed the bundled classic Mac apps (vendor/executor/apps/*.bin) into the
  // Mac folder ONE TIME each, so the hub's Applications tab offers real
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
  // `bpp` is a per-app boot override consulted when the Screen depth pref is
  // "auto": MacPaint is a B&W screen-smasher that needs the screen-backed
  // 1-bit path (#792) rather than the color default.
  type BundledApp = {
    name: string;
    bin: string;
    seedKey: string;
    bpp?: "1" | "32";
    previousSeedKeys?: string[];
    upgradeFromRsrcSha256?: string[];
  };
  const BUNDLED_APPS: BundledApp[] = [
    {
      name: "TeachText",
      bin: "TeachText.bin",
      // Legacy key from the TeachText-only seed — keep reading it so installs
      // that already got TeachText don't get a second copy under a new key.
      seedKey: "yore.executor.defaultAppsSeeded",
    },
    { name: "Flynn", bin: "Flynn.bin", seedKey: "yore.executor.seed.Flynn" },
    {
      name: "MacPaint",
      bin: "MacPaint.bin",
      seedKey: "yore.executor.seed.MacPaint",
      bpp: "1",
    },
    { name: "Geomys", bin: "Geomys.bin", seedKey: "yore.executor.seed.Geomys" },
    // Wallops — IRC client (https://jcs.org/wallops); MacTCP IRC showcase.
    // ISC. The Yore package defaults to the Buzz gateway instead of Libera.
    // Upgrade the exact prior seed in place, but preserve a deletion or a
    // user-supplied app with the same name. This is package migration metadata,
    // not an engine/host runtime carve-out.
    {
      name: "Wallops",
      bin: "Wallops.bin",
      seedKey: "yore.executor.seed.WallopsOriginalCode",
      previousSeedKeys: ["yore.executor.seed.WallopsBuzz", "yore.executor.seed.Wallops"],
      upgradeFromRsrcSha256: [
        "d19d505441df55818c7450d233d438e0e42b9be3d067916b4cf5ab1ae7d9612c",
        "a7332c039677e14ea756e390cef9db84a54ea916ede32ddef65f64e2215903f3",
      ],
    },
  ];

  /** The manifest's screen-depth override for the app being launched (by its
   *  seeded name), or null when the app declares none. */
  function bundledAppBpp(startupApp: string | null): "1" | "32" | null {
    if (!startupApp) return null;
    const name = appNameFromPath(startupApp);
    return BUNDLED_APPS.find((a) => a.name === name)?.bpp ?? null;
  }

  async function bundledRecord(app: BundledApp) {
    const url = new URL(`../../vendor/executor/apps/${app.bin}`, import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetch ${String(res.status)}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { foldIngest } = await import("../../sdk/system/files/classic-mac.ts");
    const plan = foldIngest(app.name, bytes);
    if (!plan) throw new Error("not MacBinary");
    return plan.record;
  }

  let gate: Promise<MacGate> | null = null;
  const macGate = (): Promise<MacGate> =>
    (gate ??= import("../../sdk/system/files.ts").then((vfs) =>
      createMacGate(
        vfs,
        { disk: macDir, data: executorDataDir, home: () => vfs.folder("home") },
        () =>
          Promise.all(
            BUNDLED_APPS.map(async (app) => {
              const { blob, forks } = (await bundledRecord(app)) as MacRecord & { blob?: Blob };
              return [blob ?? "", forks?.rsrc ?? ""];
            }),
          ),
      ),
    ));

  async function blobSha256(blob: Blob): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function seedOneApp(vfs: VfsMod, app: BundledApp): Promise<void> {
    const stored = readLocalStorageResult(app.seedKey);
    if (!stored.available || stored.value === "1") return;
    try {
      const dst = macDir() + "/" + app.name;
      const existing = await vfs.stat(dst).catch(() => null);
      const previousSeeded =
        app.previousSeedKeys?.some((key) => readLocalStorageResult(key).value === "1") ?? false;

      if (existing && previousSeeded && app.upgradeFromRsrcSha256) {
        const fork = await vfs.readFork(dst, "rsrc");
        if (fork && app.upgradeFromRsrcSha256.includes(await blobSha256(fork))) {
          await writeImportedRecord(dst, await bundledRecord(app));
        }
      } else if (!existing && !previousSeeded) {
        for (const dir of [executorDataDir(), macDir()]) await vfs.mkdir(dir).catch(() => {});
        await writeImportedRecord(dst, await bundledRecord(app));
      }
      writeLocalStorage(app.seedKey, "1");
    } catch (e) {
      console.warn(`[executor] ${app.name} seed failed:`, e);
    }
  }
  async function seedDefaultApps(vfs: VfsMod): Promise<void> {
    for (const app of BUNDLED_APPS) await seedOneApp(vfs, app);
  }

  /** Explicit Get from Applications may restore a one-shot bundled app that
   *  the user removed from the Mac folder. Never overwrite a file there. */
  async function getBundledApp(vfs: VfsMod, app: BundledApp): Promise<void> {
    const dst = `${macDir()}/${app.name}`;
    if (await vfs.stat(dst).catch(() => null))
      throw new Error(`${app.name} already exists in My Mac`);
    for (const dir of [executorDataDir(), macDir()]) await vfs.mkdir(dir).catch(() => {});
    await writeImportedRecord(dst, await bundledRecord(app));
    writeLocalStorage(app.seedKey, "1");
  }

  async function scanApps(vfs: VfsMod): Promise<HubApp[]> {
    const out: HubApp[] = [
      {
        key: BROWSER_KEY,
        name: "Browser",
        icon: BROWSER_ICON,
        startupApp: null,
        source: "Built in",
        installed: true,
      },
    ];
    const kids = await vfs.list(macDir()).catch(() => []);
    const apps: { path: string; name: string }[] = [];
    for (const k of kids) {
      if (k.type === "file" && k.macType === "APPL" && k.path) {
        apps.push({ path: k.path, name: k.name || appNameFromPath(k.path) });
      }
    }
    const icons = await Promise.all(apps.map((a) => iconForApp(a.path)));
    const installed = new Map(apps.map((app, index) => [app.path, { ...app, icon: icons[index] }]));
    for (const bundled of BUNDLED_APPS) {
      const path = `${macDir()}/${bundled.name}`;
      const found = installed.get(path);
      out.push({
        key: path,
        name: found?.name ?? bundled.name,
        icon: found?.icon ?? new URL(`./icons/${bundled.name}.png`, import.meta.url).href,
        startupApp: path,
        source: "Bundled",
        installed: !!found,
      });
      installed.delete(path);
    }
    for (const app of installed.values()) {
      out.push({
        key: app.path,
        name: app.name,
        icon: app.icon ?? "px-app",
        startupApp: app.path,
        source: "My Mac",
        installed: true,
      });
    }
    return out;
  }

  async function mountHub(): Promise<{ win: Window }> {
    const [{ loadCompatDb }, { buildExecutorHubView }, vfs] = await Promise.all([
      import("./compat-store.ts"),
      import("./hub-view.ts"),
      import("../../sdk/system/files.ts"),
    ]);
    const compatEntries = await loadCompatDb();
    await seedDefaultApps(vfs);
    const apps = signal<HubApp[]>(await scanApps(vfs));
    const getting = new Set<string>();
    // Keep the list live as Mac apps arrive/leave under /Home/Library/executor/Mac.
    const macWatch = vfs.watch(macDir() + "/", () => {
      void scanApps(vfs).then((a) => {
        apps.set(a);
      });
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
      (window) =>
        buildExecutorHubView(window, {
          apps,
          onLaunch: (a) => {
            void launch(a.key, a.startupApp, a.name, a.icon);
          },
          onGet: (a) => {
            const bundled = BUNDLED_APPS.find(
              (candidate) => `${macDir()}/${candidate.name}` === a.key,
            );
            if (!bundled || a.installed || getting.has(a.key)) return;
            getting.add(a.key);
            void getBundledApp(vfs, bundled)
              .then(async () => {
                apps.set(await scanApps(vfs));
              })
              .catch((err: unknown) => {
                const reason = err instanceof Error ? err.message : String(err);
                void alertDialog(`Couldn’t get “${a.name}” — ${reason}`, {
                  parent: window,
                  title: "Executor",
                });
              })
              .finally(() => getting.delete(a.key));
          },
          compatEntries,
          decorations: executorDecorations(),
          prefs: executorPrefs(),
          onPrefs: (patch: Partial<ExecutorPrefs>) => {
            setExecutorPrefs(patch);
          },
          onSwitchMode: (mode) =>
            switchDecorations(mode, { hasRunningEngine: instances.size > 0, from: window }),
        }),
    );
    win.onUnload(() => {
      hubWin = null;
      macWatch.cancel();
    });
    return { win };
  }

  function openHub(): void {
    const cached = hubWin;
    if (cached) {
      void cached.then(({ win }) => {
        showWindowGroup(win);
      });
      return;
    }
    hubWin = mountHub().catch((err: unknown) => {
      hubWin = null;
      console.error("[executor] hub failed to open:", err);
      throw err;
    });
  }

  async function openFileImpl(opened: object): Promise<void> {
    // Run-from-anywhere (#660): a classic APPLICATION living OUTSIDE the Mac
    // folder is not moved into it. (Documents + disk images still take the
    // organize-into-Mac path below.)
    const entry = opened as { path?: string; name?: string; origName?: string };
    const { path } = entry;
    const inside = !path || path === macDir() || path.startsWith(macDir() + "/");
    if (path && !inside) {
      const vfs = await import("../../sdk/system/files.ts");
      const rec = await vfs.stat(path).catch(() => null);
      if (rec && (rec as { macType?: string }).macType === "APPL") {
        const appIcon = await iconForApp(path);
        await launch(path, path, appNameFromPath(path), appIcon);
        return;
      }
    }

    let result: PlaceResult;
    try {
      result = await bringFileToMac(entry);
    } catch (err) {
      console.warn("[executor] openFile move failed:", err);
      // Same as the placement confirm above — no Executor window to sheet onto.
      const { alertDialog } = await import("../../sdk/system/dialog.ts");
      await alertDialog("Couldn’t move the file into the Mac.", { title: "Executor" });
      return;
    }
    if (!result.placed) return; // user cancelled
    if (result.startupApp) {
      // A classic application → its own instance (dedup by path), labelled +
      // iconned with the app's own name/icon.
      const appIcon = await iconForApp(result.startupApp);
      await launch(
        result.startupApp,
        result.startupApp,
        appNameFromPath(result.startupApp),
        appIcon,
      );
    } else {
      // A document / disk image → the Browser (opened from there for now).
      await launch(BROWSER_KEY, null, "Browser", BROWSER_ICON);
    }
  }

  return {
    // Start-menu launch opens the Executor hub (the launcher window), NOT an
    // engine — pick what to run from Applications, or tweak engine prefs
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
