// Wine — runs Windows 98 (Win32 PE) executables via the vendored
// berrry-wine interpreter. One app, two jobs:
//   • a catalog window (Start-menu launch) that browses ~60 demo programs,
//     downloads them on first run, and has an "Open…" button to run a local
//     .exe from your files;
//   • the runner itself — one window per exe (instanceKey by inode), each an
//     isolated interpreter instance in a dedicated Worker whose guest windows
//     render via the wine-worker-shell.ts driver (managed or native/CSD
//     decorations).
//
// DOM-free lifecycle (the no-DOM gate): view.ts / catalog-view.ts build the
// window, wine-worker-shell.ts (the DOM driver) owns the canvas/engine and
// drives the guest Worker (worker/guest-main.ts).
//
// openFile sniffs the exe header (pe.ts): Win32 PE boots here; a DOS-only MZ
// (or NE) program hands off to DOSBox's openFile — so ".exe opens the right
// machine" regardless of which app the extension routed to. `.hlp` files boot
// the vendored Microsoft winhlp32.exe under berrry-wine.

import { isAppWindowVisible } from "../../sdk/system/apps.ts";
import { DOSBox } from "../../sdk/system/scripting/clients.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup, destroyWindowGroup } from "../../sdk/system/windows.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import {
  chooseDocument,
  noteDocumentRecent,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import * as files from "../../sdk/system/files.ts";
import type { EmulatedAccess } from "../../sdk/system/emulated.ts";
import { buildWineView } from "./view.ts";
import { createWineWorkerDriver } from "./wine-worker-shell.ts";
import { wineInstanceToken, type WineDriver, type WineBootInput } from "./wine-common.ts";
import type { WineLaunchSetup } from "./worker/protocol.ts";
import { sniffExeKind } from "./pe.ts";
import { wineDecorations } from "./settings.ts";
import { WINE_DEMOS, WINE_DEMO_GROUPS, type WineDemo } from "./catalog.ts";
import { WINE_LOCAL_DEMOS, WINE_LOCAL_DEMO_GROUPS, withLocalExtraFiles } from "./catalog-local.ts";
import {
  installDemo,
  isInstalled,
  removeDemo,
  exePath,
  demoDlls,
  demoSetup,
  demoBaseUrl,
  isCatalogCode,
} from "./demos-store.ts";
import { EXE_COMPANION_REMOTES } from "./companions.ts";
import { buildDemosView, type DemoRow, type DemosViewHandle } from "./catalog-view.ts";
import { entryName, mayStart, type WineEntry } from "./may-start.ts";
import { hlpBootInput, loadWinHlp32 } from "./hlp-open.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { propertyAt } from "../../sdk/std/record.ts";

/** Upstream demos + Yore-local entries (PuTTY, mIRC, …). Locals first so Internet
 *  shows up near the top of the category rail. Upstream entries carry any files
 *  the desktop adds to them (Winamp's MIDI plug-in). */
const ALL_DEMOS: WineDemo[] = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS.map(withLocalExtraFiles)];
const ALL_DEMO_GROUPS: string[] = [
  ...WINE_LOCAL_DEMO_GROUPS,
  ...WINE_DEMO_GROUPS.filter((g) => !WINE_LOCAL_DEMO_GROUPS.includes(g)),
];

export interface WineLaunchOptions {
  /** Extra command line (e.g. "/s" for screensavers — defaulted for .scr). */
  args?: string;
  /** GetVersion override some apps need. */
  winver?: number;
  /** DLL basenames to force-load beyond import-table detection. */
  dlls?: string[];
  /** A catalog program's installer state and engine mounts. */
  setup?: WineLaunchSetup;
}

interface WineWindowInstance {
  driver: WineDriver;
  booted: boolean;
}

/** Fetch companion PEs (e.g. wordpad.exe for write.exe) when missing from the
 *  sibling snapshot — covers Open… of a lone write.exe and older installs
 *  that predate DEMO_COMPANION_REMOTES. */
async function ensureCompanionExes(
  exeName: string,
  siblings: NonNullable<WineBootInput["siblings"]>,
): Promise<NonNullable<WineBootInput["siblings"]>> {
  const remotes = propertyAt(EXE_COMPANION_REMOTES, exeName.toLowerCase());
  if (!remotes?.length) return siblings;
  const seen = new Set(
    siblings.map((s) => {
      const p = s.relPath.replace(/\\/g, "/");
      return p.slice(p.lastIndexOf("/") + 1).toLowerCase();
    }),
  );
  const out = siblings.slice();
  const base = demoBaseUrl();
  for (const remote of remotes) {
    const name = remote.slice(remote.lastIndexOf("/") + 1);
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    try {
      const resp = await fetch(base + remote);
      if (!resp.ok) continue;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (!(await isCatalogCode(bytes))) continue;
      out.push({ relPath: name, bytes });
      seen.add(key);
    } catch {
      /* companion fetch is best-effort; launch may still fail clearly */
    }
  }
  return out;
}

export function create() {
  // Live drivers for onQuit teardown (the registry drops windows before
  // toolkit hooks could reach them — same reasoning as DOSBox/ClassiCube).
  const retirement = new AsyncRetirement();
  const drivers = new Set<WineDriver>();
  const ownedShutdowns = new WeakSet<Promise<void>>();
  function ownShutdown(driver: WineDriver, onSettled?: () => void): void {
    const completion = driver.teardown();
    // The real driver caches its shutdown receipt. Failure, close and quit
    // may all encounter it, including after it has already rejected.
    if (!ownedShutdowns.has(completion)) {
      ownedShutdowns.add(completion);
      retirement.own(completion);
    }
    if (onSettled) completion.then(onSettled, onSettled);
  }
  const catalogViews = new Set<DemosViewHandle>();

  /** Whether it was started: not when it cannot be, or the user said no. */
  async function openExeEntry(entry: WineEntry, opts: WineLaunchOptions): Promise<boolean> {
    let name = entryName(entry);
    const isHlp = /\.hlp$/i.test(name);

    let bytes = new Uint8Array(0);
    let siblings: WineBootInput["siblings"] = [];
    let mirrorDir: string | undefined;
    let launchArgs = opts.args;
    let access: EmulatedAccess = "own";
    let registry: string | undefined = "help";
    // Window / progress label — keep the .hlp basename when we rewrite `name`
    // to winhlp32.exe so the taskbar still says "mirc.hlp", not the viewer.
    let labelName = name;

    // The alerts in this launch path are deliberately screen modals: the
    // open-file intent can arrive from Filer, the desktop or a yore: URL, so
    // there is no Wine window yet to attach a sheet to.
    const blob = await files.readBlob(entry.path).catch(() => null);
    if (!blob) {
      await alertDialog(`Can’t read “${name}”.`, { title: "Berrrywine" });
      return false;
    }
    const fileBytes = new Uint8Array(await blob.arrayBuffer());

    // Classic WinHelp (.hlp) — not a PE. Boot Microsoft winhlp32.exe with the
    // help file (+ viewer companions) as C:\ siblings. Generic: no app-name
    // branching — any .hlp takes this path. The viewer is ours and the file is
    // not: a help file can hold macros, so the viewer gets that file and nothing
    // else of the user's.
    if (isHlp) {
      let viewer: Awaited<ReturnType<typeof loadWinHlp32>>;
      try {
        viewer = await loadWinHlp32();
      } catch {
        await alertDialog(`Help viewer isn’t available.`, { title: "Berrrywine" });
        return false;
      }
      const boot = hlpBootInput(name, fileBytes, viewer.exe, viewer.companions);
      name = boot.name;
      // Copy so `bytes` stays Uint8Array<ArrayBuffer> (fetch buffers may be
      // ArrayBufferLike under TS 6's generic Uint8Array).
      bytes = new Uint8Array(boot.bytes);
      siblings = boot.siblings.map((s) => ({
        relPath: s.relPath,
        bytes: new Uint8Array(s.bytes),
      }));
      launchArgs = boot.args;
      labelName = entryName(entry);
    } else {
      bytes = fileBytes;
      const kind = sniffExeKind(bytes);
      if (kind === "dos") {
        await DOSBox.openProgram({
          path: entry.path,
          ...(typeof entry.name === "string" ? { name: entry.name } : {}),
          ...(typeof entry.origName === "string" ? { origName: entry.origName } : {}),
        });
        return true;
      }
      if (kind === "unknown") {
        await alertDialog(`“${name}” doesn’t look like a Windows program.`, {
          title: "Berrrywine",
        });
        return false;
      }
      const start = await mayStart(files, entry, name, bytes).catch(async (error: unknown) => {
        await alertDialog(error instanceof Error ? error.message : String(error), {
          title: "Berrrywine",
        });
        return null;
      });
      if (!start) return false;
      ({ access, siblings, registry } = start);
      siblings = await ensureCompanionExes(name, siblings);
      // Assembly's ShellExecuteA is a no-op success — Write would ExitProcess
      // immediately, so boot WordPad directly when the companion is present.
      if (/^write\.exe$/i.test(name)) {
        const wp = siblings.find((s) => {
          const base = s.relPath.replace(/\\/g, "/");
          return /^wordpad\.exe$/i.test(base.slice(base.lastIndexOf("/") + 1));
        });
        if (wp) {
          name = "wordpad.exe";
          // Copy so `bytes` stays Uint8Array<ArrayBuffer> (sibling buffers may
          // be ArrayBufferLike under TS 6's generic Uint8Array).
          bytes = new Uint8Array(wp.bytes);
          siblings = await ensureCompanionExes(name, siblings);
        }
      }
      mirrorDir = start.dir && files.isWritablePath(start.dir) ? start.dir : undefined;
    }

    const mode = wineDecorations();
    const native = mode === "native";
    // Per-instance group so Calc + Notepad don't share one taskbar cluster /
    // z-stack, and sibling guest windows can independent-stack within it.
    const group = "berrrywine-" + wineInstanceToken(String(entry.id ?? entry.path));
    let primaryWindow: Window | null = null;
    let instRef: WineWindowInstance | null = null;
    const { win, value } = await mountToolkitInstanceWindow<WineWindowInstance>(
      {
        app: "berrrywine",
        instanceKey: String(entry.id ?? entry.path),
        title: labelName,
        label: labelName,
        noResize: true,
        noMaximize: true,
        // The window IS the loading UI: it opens straight away carrying the
        // view's boot panel (program name / bar / live status) and becomes the
        // guest surface at adoption — no separate progress dialog, which the
        // WM could out-live anyway (a taskbar-button click un-minimizes a
        // booting window whether or not a dialog is up, which is how the blank
        // frameless box got on screen). Yore window stays until adoption even in
        // native/CSD mode so the boot panel is titled, draggable and
        // cancellable via ×; the driver strips it by tagging `wl-csd`, which
        // hides the titlebar (window-surface.ts).
        // Only the pre-adopt boot panel size (keep modest so native/CSD
        // doesn't flash a huge empty window box).
        width: 380,
        height: 150,
        onClose: (w) => {
          if (!instRef?.driver.requestClose()) destroyWindowGroup(w);
        },
      },
      (window) => {
        primaryWindow = window;
        // Native/CSD hands the frame to the guest at adoption and never
        // updates the Yore title after that, so keep it the bare program label —
        // it's what the taskbar button shows for the rest of the session.
        window.title(native ? labelName : labelName + " — Berrrywine");
        const view = buildWineView(window, native, labelName, "Starting…");
        const cbs = {
          onStatus: (m: string) => {
            view.setStatus(m);
          },
          onAdopted: () => {
            view.clearLoading();
            if (primaryWindow) showWindowGroup(primaryWindow);
          },
          onFailed: (message: string) => {
            try {
              if (instRef) ownShutdown(instRef.driver);
            } catch {
              /* ignore */
            }
            // The guest window is destroyed on the line above, so this
            // failure notice has nothing left to sheet onto.
            if (primaryWindow) destroyWindowGroup(primaryWindow);
            retirement.own(alertDialog(message, { title: "Berrrywine" }));
          },
          setTitle: (t: string) => window.title(t),
          getPrimaryWin: () => primaryWindow,
        };
        return { driver: createWineWorkerDriver(view.host, cbs, mode, group), booted: false };
      },
    );
    const inst = value;
    instRef = inst;
    win.onUnload(() => {
      ownShutdown(inst.driver, () => {
        drivers.delete(inst.driver);
      });
    });
    showWindowGroup(win);
    if (!inst.booted) {
      inst.booted = true;
      drivers.add(inst.driver);
      void inst.driver
        .boot({
          name,
          bytes,
          siblings,
          mirrorDir,
          args: launchArgs ?? (/\.scr$/i.test(name) ? "/s" : undefined),
          winver: opts.winver,
          dlls: opts.dlls,
          setup: opts.setup,
          access,
          registry,
        })
        .catch(() => {
          /* surfaced by the driver */
        });
    }
    return true;
  }

  // ── "Open…" — run a local .exe from the VFS ──────────────────────────────
  // The desktop's document dialog: programs only, with the programs run
  // lately on its Recent tab.
  const programs: DocumentCfg = {
    app: "berrrywine",
    appLabel: "Berrrywine",
    fileIcon: "px-wine",
    canCreate: false,
    fileAccept: ".exe,.scr",
    get startFolder() {
      return files.folder("home");
    },
    open: async (path) => {
      const entry = (await files.stat(path)) as WineEntry | null;
      if (!entry) return;
      noteDocumentRecent(programs, path);
      await openExeEntry(entry, {});
    },
  };
  async function openLocal(from: Window | null): Promise<void> {
    await chooseDocument(programs, { parent: from });
  }

  // ── Catalog window (the app's main window) ───────────────────────────────
  let busy = false;

  async function scanRows(): Promise<DemoRow[]> {
    return Promise.all(
      ALL_DEMOS.map(async (demo) => ({ demo, installed: await isInstalled(demo) })),
    );
  }

  async function refreshCatalog(view: DemosViewHandle): Promise<void> {
    const rows = await scanRows();
    view.handle.setRows(rows);
    const installed = rows.filter((r) => r.installed).length;
    view.handle.setStatus(
      `${String(rows.length)} programs · ${String(installed)} installed — double-click to run, or Open…`,
    );
  }

  async function runDemo(
    view: DemosViewHandle,
    demo: WineDemo,
    from: Window | null,
  ): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (!(await isInstalled(demo))) {
        view.handle.setStatus(`Downloading ${demo.label}…`);
        view.handle.setProgress(0);
        await installDemo(demo, ({ done, total, label }) => {
          view.handle.setProgress(Math.round((done / total) * 100));
          view.handle.setStatus(
            `Downloading ${demo.label} — ${label} (${String(done)}/${String(total)})`,
          );
        });
        await refreshCatalog(view);
      } else {
        // An install predating a catalog change is missing whatever the entry
        // gained since (new data files, or a corrected guest layout — Comic
        // Chat's ComicArt tree used to install flat). isInstalled() only proves
        // the exe is there, so top up the rest: installDemo skips every file
        // already present, making this a no-op for an up-to-date install.
        // Best-effort — a straggler must not block launching what IS installed.
        await installDemo(demo).catch(() => {});
      }
      view.handle.setStatus(`Launching ${demo.label}…`);
      const entry = (await files.stat(exePath(demo))) as WineEntry | null;
      if (!entry) throw new Error("installed file vanished");
      const started = await openExeEntry(entry, {
        args: demo.args,
        winver: demo.winver,
        dlls: demoDlls(demo),
        setup: demoSetup(demo),
      });
      view.handle.setStatus(started ? `Launched ${demo.label}` : `${demo.label} was not started`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      view.handle.setStatus(`Failed: ${msg}`);
      await alertDialog(`Couldn’t get “${demo.label}” — ${msg}`, {
        parent: from,
        title: "Berrrywine",
      });
    } finally {
      view.handle.setProgress(null);
      busy = false;
    }
  }

  async function removeDemoFlow(
    view: DemosViewHandle,
    demo: WineDemo,
    from: Window | null,
  ): Promise<void> {
    const ok = await confirmDialog(`Move “${demo.label}” to the Trash?`, {
      parent: from,
      title: "Berrrywine",
      okLabel: "Remove",
    });
    if (!ok) return;
    await removeDemo(demo).catch(() => {});
    await refreshCatalog(view);
  }

  // Singleton catalog window (fixed instanceKey — mountWindow's cache dedups
  // concurrent opens and returns the existing window on re-launch).
  async function showCatalog(): Promise<void> {
    const { win, value } = await mountToolkitInstanceWindow<DemosViewHandle>(
      {
        app: "berrrywine",
        instanceKey: "berrrywine:catalog",
        title: "Berrrywine",
        label: "Berrrywine",
        minimized: true,
        width: 680,
        height: 460,
        minWidth: 480,
        minHeight: 300,
      },
      (window) => {
        window.title("Berrrywine");
        let viewRef: DemosViewHandle | undefined;
        function catalogView(): DemosViewHandle {
          if (!viewRef) throw new Error("Wine catalog is not initialized");
          return viewRef;
        }
        const view = buildDemosView(window, {
          groups: ALL_DEMO_GROUPS,
          onRun: (demo) => runDemo(catalogView(), demo, window),
          onRemove: (demo) => removeDemoFlow(catalogView(), demo, window),
          onOpen: () => openLocal(window),
        });
        viewRef = view;
        return view;
      },
    );
    catalogViews.add(value);
    win.onUnload(() => {
      catalogViews.delete(value);
      value.dispose();
    });
    showWindowGroup(win);
    retirement.own(refreshCatalog(value));
  }

  function hide(): void {
    for (const w of getAllInstanceWindows("berrrywine")) hideWindowGroup(w);
  }

  function isVisible(): boolean {
    return isAppWindowVisible("berrrywine");
  }

  return {
    show: showCatalog,
    hide,
    isVisible,
    openFile: async (entry: WineEntry): Promise<void> => {
      await openExeEntry(entry, {});
    },
    /** Published intent: run an exe by VFS path with hints. */
    async openExe(path: string, opts: WineLaunchOptions = {}): Promise<void> {
      const entry = (await files.stat(path)) as WineEntry | null;
      if (!entry) {
        await alertDialog(`“${path}” isn’t there any more.`, { title: "Berrrywine" });
        return;
      }
      await openExeEntry(entry, opts);
    },
    async onQuit(): Promise<void> {
      let failed = false;
      let primary: unknown;
      try {
        for (const driver of drivers) ownShutdown(driver);
        drivers.clear();
        for (const view of catalogViews) view.dispose();
        catalogViews.clear();
      } catch (error) {
        failed = true;
        primary = error;
      }
      try {
        await retirement.settled();
      } catch (cleanup) {
        if (failed && cleanup !== primary)
          throw new AggregateError(
            [primary, cleanup],
            "Wine shutdown and resource retirement failed",
          );
        throw cleanup;
      }
      if (failed) throw primary;
    },
  };
}
