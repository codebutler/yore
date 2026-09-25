// Wine — runs Windows 98 (Win32 PE) executables via the vendored
// wine-assembly interpreter. One app, two jobs:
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
// the vendored Microsoft winhlp32.exe under wine-assembly (not BoxedWine).

import { isAppWindowVisible, loadAppModule } from "../../../sdk/system/apps.ts";
import { getAllInstanceWindows } from "../../../sdk/system/windows/mount.ts";
import {
  showWindowGroup,
  hideWindowGroup,
  destroyWindowGroup,
} from "../../../sdk/system/windows.ts";
import {
  mountToolkitInstanceWindow,
  onWindowClose,
} from "../../../sdk/system/windows/toolkit-app.ts";
import { alertDialog, dialogsFor } from "../../../sdk/system/dialog.ts";
import {
  stat as vfsStat,
  list as vfsList,
  readBlob,
  isWritablePath,
} from "../../../sdk/system/files.ts";
import { pickPath } from "../../../sdk/system/dialog/internal/file-picker.ts";
import { buildWineView } from "./view.ts";
import { createWineWorkerDriver } from "./wine-worker-shell.ts";
import { createBoxedWineDriver } from "./engines/boxed/boxed-driver.ts";
import { boxedPackageForDemo } from "./engines/boxed/packages.ts";
import { buildAppZipFromSiblings } from "./engines/boxed/app-zip.ts";
import {
  augmentSiblingsWithRuntimeDlls,
  wineInstanceToken,
  type WineDriver,
  type WineBootInput,
} from "./wine-common.ts";
import { detectRequiredDlls, sniffExeKind } from "./pe.ts";
import {
  wineDecorations,
  wineEngine,
  setWineEngine,
  wineEngineStatus,
  type WineEngine,
} from "./settings.ts";
import { WINE_DEMOS, WINE_DEMO_GROUPS, type WineDemo } from "./catalog.ts";
import { WINE_LOCAL_DEMOS, WINE_LOCAL_DEMO_GROUPS } from "./catalog-local.ts";
import {
  installDemo,
  isInstalled,
  removeDemo,
  exePath,
  demoDlls,
  demoBaseUrl,
} from "./demos-store.ts";
import { EXE_COMPANION_REMOTES } from "./companions.ts";
import { buildDemosView, type DemoRow, type DemosViewHandle } from "./catalog-view.ts";
import { hlpBootInput, loadWinHlp32 } from "./hlp-open.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";

const RUNTIME_DLL_BASE = new URL("../../../vendor/wine-runtime/", import.meta.url).href;

/** Upstream demos + Yore-local entries (PuTTY, mIRC, …). Locals first so Internet
 *  shows up near the top of the category rail. */
const ALL_DEMOS: WineDemo[] = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS];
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
  /** Catalog demo id — selects vendored BoxedWine zip when present. */
  demoId?: string;
}

// Sibling-import budget: everything next to the exe becomes the guest's C:\,
// but a user's folder shouldn't drag the whole disk in.
const MAX_SIBLING_DEPTH = 4;
const MAX_SIBLING_FILE = 64 * 1024 * 1024;
const MAX_SIBLING_TOTAL = 192 * 1024 * 1024;

interface WineWindowInstance {
  driver: WineDriver;
  booted: boolean;
}

// Minimal structural view of a VFS record as this app touches it (js/vfs/
// index.js's stat()/list() results — the .js module carries no exported
// types, so callers cast to a local shape, same convention as
// dosbox-window.ts/tic80-window.ts's `{ path?; origName?; name? }` casts).
interface WineEntry {
  id?: string | number;
  path: string;
  type?: string;
  origName?: string;
  name?: string;
}

function entryName(entry: WineEntry): string {
  return String(entry?.origName || entry?.name || "app.exe");
}

// Read the exe's folder (recursively, capped) into guest-VFS material.
async function gatherSiblings(entry: WineEntry): Promise<WineBootInput["siblings"]> {
  const out: WineBootInput["siblings"] = [];
  const dir = String(entry.path).slice(0, String(entry.path).lastIndexOf("/"));
  if (!dir) return out;
  let total = 0;
  async function walk(path: string, prefix: string, depth: number): Promise<void> {
    if (depth > MAX_SIBLING_DEPTH) return;
    let entries: WineEntry[] = [];
    try {
      entries = (await vfsList(path)) as WineEntry[];
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.type === "folder") {
        await walk(e.path, prefix + entryName(e) + "/", depth + 1);
        continue;
      }
      if (e.type !== "file" || e.path === entry.path) continue;
      try {
        const blob = await readBlob(e.path);
        if (!blob || blob.size > MAX_SIBLING_FILE) continue;
        if (total + blob.size > MAX_SIBLING_TOTAL) return;
        total += blob.size;
        out.push({
          relPath: prefix + entryName(e),
          bytes: new Uint8Array(await blob.arrayBuffer()),
        });
      } catch {
        /* unreadable sibling — skip */
      }
    }
  }
  await walk(dir, "", 0);
  return out;
}

/** Fetch companion PEs (e.g. wordpad.exe for write.exe) when missing from the
 *  sibling snapshot — covers Open… of a lone write.exe and older installs
 *  that predate DEMO_COMPANION_REMOTES. */
async function ensureCompanionExes(
  exeName: string,
  siblings: NonNullable<WineBootInput["siblings"]>,
): Promise<NonNullable<WineBootInput["siblings"]>> {
  const remotes = EXE_COMPANION_REMOTES[exeName.toLowerCase()];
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
      out.push({ relPath: name, bytes: new Uint8Array(await resp.arrayBuffer()) });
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
  const drivers = new Set<WineDriver>();
  const catalogViews = new Set<DemosViewHandle>();

  async function openExeEntry(entry: WineEntry, opts: WineLaunchOptions): Promise<void> {
    let name = entryName(entry);
    const engine = wineEngine();
    // Classic WinHelp needs wine-assembly's Win32 surface for winhlp32.exe —
    // never route .hlp through BoxedWine even if that's the catalog default.
    const isHlp = /\.hlp$/i.test(name);
    const useBoxed = engine === "boxed" && !isHlp;
    const boxedPkg = opts.demoId ? boxedPackageForDemo(opts.demoId) : null;
    // Vendored zip fast-path (SkiFree / PuTTY) — no VFS PE read.
    const packagedBoxed = useBoxed && !!boxedPkg;

    let bytes = new Uint8Array(0);
    let siblings: WineBootInput["siblings"] = [];
    let mirrorDir: string | undefined;
    let appZipBytes: Uint8Array | undefined;
    let launchArgs = opts.args;
    // Window / progress label — keep the .hlp basename when we rewrite `name`
    // to winhlp32.exe so the taskbar still says "mirc.hlp", not the viewer.
    let labelName = name;

    // The alerts in this launch path are deliberately screen modals: the
    // open-file intent can arrive from Filer, the desktop or a yore: URL, so
    // there is no Wine window yet to attach a sheet to.
    if (!packagedBoxed) {
      const blob = await readBlob(entry.path).catch(() => null);
      if (!blob) {
        await alertDialog(`Can’t read “${name}”.`, { title: "Wine" });
        return;
      }
      const fileBytes = new Uint8Array(await blob.arrayBuffer());

      // Classic WinHelp (.hlp) — not a PE. Boot Microsoft winhlp32.exe with the
      // help file (+ viewer companions) as C:\ siblings. Generic: no app-name
      // branching — any .hlp takes this path.
      if (isHlp) {
        let viewer: Awaited<ReturnType<typeof loadWinHlp32>>;
        try {
          viewer = await loadWinHlp32();
        } catch {
          await alertDialog(`Help viewer isn’t available.`, { title: "Wine" });
          return;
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
          const dos = (await loadAppModule("dosbox")) as
            | { openFile?: (e: WineEntry) => Promise<void> | void }
            | undefined;
          if (typeof dos?.openFile === "function") return dos.openFile(entry);
          return;
        }
        if (kind === "unknown") {
          await alertDialog(`“${name}” doesn’t look like a Windows program.`, { title: "Wine" });
          return;
        }
        siblings = await gatherSiblings(entry);
        siblings = await ensureCompanionExes(name, siblings);
        // Assembly's ShellExecuteA is a no-op success — Write would ExitProcess
        // immediately. BoxedWine's real Wine chains to wordpad.exe; here we
        // boot WordPad directly when the companion is present.
        if (!useBoxed && /^write\.exe$/i.test(name)) {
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
        const exeDir = String(entry.path).slice(0, String(entry.path).lastIndexOf("/"));
        mirrorDir = exeDir && isWritablePath(exeDir) ? exeDir : undefined;
        if (useBoxed) {
          // Assembly resolves VC6/MFC via the worker; BoxedWine needs those DLLs
          // inside the app zip (C:\files) — Wine's LoadLibrary looks next to the PE.
          siblings = await augmentSiblingsWithRuntimeDlls({
            exeBytes: bytes,
            siblings,
            extraDlls: opts.dlls,
            detect: detectRequiredDlls,
            runtimeDllBase: RUNTIME_DLL_BASE,
          });
          // Snapshot exe folder → MEMFS zip mounted as C:\files (same contract as ski32.zip).
          appZipBytes = buildAppZipFromSiblings(name, bytes, siblings);
        }
      }
    }

    // wineyore.drv paints the full HWND (incl. Win98 NC). Match Assembly: default
    // native/CSD so guest window IS the frame. Forcing managed here while the
    // rootless host used wineDecorations() (native) produced double titlebars
    // + black gutters. User can still pick managed via cb.wine.decorations.
    const mode = wineDecorations();
    const native = mode === "native";
    const label = packagedBoxed ? boxedPkg!.label : labelName;
    const title = useBoxed ? `${label} — BoxedWine` : labelName;
    const program = packagedBoxed ? boxedPkg!.program : name;
    // Per-instance group so Calc + Notepad don't share one taskbar cluster /
    // z-stack, and sibling guest windows can independent-stack within it.
    const group = "wine-" + wineInstanceToken(String(entry.id ?? entry.path));
    let primaryWindow: Window | null = null;
    let instRef: WineWindowInstance | null = null;
    const { win, value } = await mountToolkitInstanceWindow<WineWindowInstance>(
      {
        app: "wine",
        instanceKey: String(entry.id ?? entry.path) + (useBoxed ? ":boxed" : ""),
        title,
        label,
        noResize: !useBoxed,
        noMaximize: !useBoxed,
        // The window IS the loading UI: it opens straight away carrying the
        // view's boot panel (program name / bar / live status) and becomes the
        // guest surface at adoption — no separate progress dialog, which the
        // WM could out-live anyway (a taskbar-button click un-minimizes a
        // booting window whether or not a dialog is up, which is how the blank
        // frameless box got on screen). Yore window stays until adoption even in
        // native/CSD mode so the boot panel is titled, draggable and
        // cancellable via ×; the driver strips it by tagging `wl-csd`, which
        // hides the titlebar (window-surface.ts).
        // BoxedWine rootless resizes to the guest HWND on CREATE; these are
        // only the pre-adopt boot panel size (keep modest so native/CSD
        // doesn't flash a huge empty window box).
        width: useBoxed ? 480 : 380,
        height: useBoxed ? 320 : 150,
        onClose: (w) => {
          if (!instRef?.driver.requestClose()) destroyWindowGroup(w);
        },
      },
      (window) => {
        primaryWindow = window;
        // Native/CSD hands the frame to the guest at adoption and never
        // updates the Yore title after that, so keep it the bare program label —
        // it's what the taskbar button shows for the rest of the session.
        window.title(native ? label : useBoxed ? title : labelName + " — Wine");
        const view = buildWineView(
          window,
          native,
          label,
          useBoxed ? "Starting BoxedWine…" : "Starting…",
        );
        let driver: WineDriver | undefined;
        {
          const cbs = {
            onStatus: (m: string) => view.setStatus(m),
            onAdopted: () => {
              view.clearLoading();
              if (primaryWindow) showWindowGroup(primaryWindow);
            },
            onFailed: (message: string) => {
              try {
                instRef?.driver.teardown();
              } catch {
                /* ignore */
              }
              // The guest window is destroyed on the line above, so this
              // failure notice has nothing left to sheet onto.
              if (primaryWindow) destroyWindowGroup(primaryWindow);
              void alertDialog(message, { title: useBoxed ? "BoxedWine" : "Wine" });
            },
            setTitle: (t: string) => window.title(t),
            getPrimaryWin: () => primaryWindow,
          };
          driver = useBoxed
            ? createBoxedWineDriver(view.host, cbs, {
                appZip: packagedBoxed ? boxedPkg!.appZip : "app.zip",
                appZipBytes: packagedBoxed ? undefined : appZipBytes,
                program,
                resolution: boxedPkg?.resolution || "800x600",
                instanceKey: String(entry.id ?? entry.path),
                decorations: mode,
              })
            : createWineWorkerDriver(view.host, cbs, mode, group);
        }
        return { driver: driver!, booted: false };
      },
    );
    const inst = value;
    instRef = inst;
    onWindowClose(win, () => {
      inst.driver.teardown();
      drivers.delete(inst.driver);
    });
    showWindowGroup(win);
    if (!inst.booted) {
      inst.booted = true;
      drivers.add(inst.driver);
      void inst.driver
        .boot({
          name: program,
          bytes,
          siblings,
          mirrorDir,
          args: launchArgs ?? (/\.scr$/i.test(name) ? "/s" : undefined),
          winver: opts.winver,
          dlls: opts.dlls,
        })
        .catch(() => {
          /* surfaced by the driver */
        });
    }
  }

  // ── "Open…" — run a local .exe from the VFS ──────────────────────────────
  async function openLocal(from: Window | null): Promise<void> {
    const path = await pickPath({
      title: "Run Windows Program",
      mode: "file",
      startPath: "/Home",
      okLabel: "Run",
    });
    if (!path || typeof path !== "string") return;
    const entry = (await vfsStat(path)) as WineEntry | null;
    if (!entry) return;
    if (!/\.(exe|scr)$/i.test(entryName(entry))) {
      await dialogsFor(from).alert("Pick a Windows program (.exe or .scr).", { title: "Wine" });
      return;
    }
    await openExeEntry(entry, {});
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
    view.setRows(rows);
    const installed = rows.filter((r) => r.installed).length;
    view.setStatus(
      `${rows.length} programs · ${installed} installed · ${wineEngineStatus()} — double-click to run, or Open…`,
    );
  }

  function onEngineChange(view: DemosViewHandle, engine: WineEngine): void {
    setWineEngine(engine);
    view.setStatus(wineEngineStatus(engine));
  }

  async function runDemo(
    view: DemosViewHandle,
    demo: WineDemo,
    from: Window | null,
  ): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      // Vendored BoxedWine zips (SkiFree / PuTTY) — skip VFS install.
      if (wineEngine() === "boxed" && boxedPackageForDemo(demo.id)) {
        view.setStatus(`Launching ${demo.label} (BoxedWine)…`);
        await openExeEntry(
          { path: `/Home/Library/Wine/Programs/${demo.id}/.boxed`, id: `boxed:${demo.id}` },
          { demoId: demo.id },
        );
        view.setStatus(`Launched ${demo.label} (BoxedWine)`);
        return;
      }
      if (!(await isInstalled(demo))) {
        view.setStatus(`Downloading ${demo.label}…`);
        view.setProgress(0);
        await installDemo(demo, ({ done, total, label }) => {
          view.setProgress(Math.round((done / total) * 100));
          view.setStatus(`Downloading ${demo.label} — ${label} (${done}/${total})`);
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
      const eng = wineEngine() === "boxed" ? "BoxedWine" : "Wine";
      view.setStatus(`Launching ${demo.label} (${eng})…`);
      const entry = (await vfsStat(exePath(demo))) as WineEntry | null;
      if (!entry) throw new Error("installed file vanished");
      await openExeEntry(entry, {
        args: demo.args,
        winver: demo.winver,
        dlls: demoDlls(demo),
        demoId: demo.id,
      });
      view.setStatus(`Launched ${demo.label}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      view.setStatus(`Failed: ${msg}`);
      await dialogsFor(from).alert(`Couldn’t get “${demo.label}” — ${msg}`, { title: "Wine" });
    } finally {
      view.setProgress(null);
      busy = false;
    }
  }

  async function removeDemoFlow(
    view: DemosViewHandle,
    demo: WineDemo,
    from: Window | null,
  ): Promise<void> {
    const ok = await dialogsFor(from).confirm(`Move “${demo.label}” to the Trash?`, {
      title: "Wine",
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
        app: "wine",
        instanceKey: "wine:catalog",
        title: "Wine",
        label: "Wine",
        minimized: true,
        width: 680,
        height: 460,
        minWidth: 480,
        minHeight: 300,
      },
      (window) => {
        window.title("Wine");
        let viewRef: DemosViewHandle | undefined;
        const view = buildDemosView(window, {
          groups: ALL_DEMO_GROUPS,
          onRun: (demo) => void runDemo(viewRef!, demo, window),
          onRemove: (demo) => void removeDemoFlow(viewRef!, demo, window),
          onOpen: () => void openLocal(window),
          onEngine: (engine) => onEngineChange(viewRef!, engine),
        });
        viewRef = view;
        return view;
      },
    );
    catalogViews.add(value);
    onWindowClose(win, () => {
      catalogViews.delete(value);
      value.dispose();
    });
    showWindowGroup(win);
    void refreshCatalog(value);
  }

  function hide(): void {
    for (const w of getAllInstanceWindows("wine")) hideWindowGroup(w);
  }

  function isVisible(): boolean {
    return isAppWindowVisible("wine");
  }

  return {
    show: showCatalog,
    hide,
    isVisible,
    openFile: (entry: WineEntry) => openExeEntry(entry, {}),
    /** Published intent: run an exe by VFS path with hints. */
    async openExe(path: string, opts: WineLaunchOptions = {}): Promise<void> {
      const entry = (await vfsStat(path)) as WineEntry | null;
      if (!entry) {
        await alertDialog(`“${path}” isn’t there any more.`, { title: "Wine" });
        return;
      }
      await openExeEntry(entry, opts);
    },
    onQuit(): void {
      for (const d of drivers) d.teardown();
      drivers.clear();
      for (const view of catalogViews) view.dispose();
      catalogViews.clear();
    },
  };
}
