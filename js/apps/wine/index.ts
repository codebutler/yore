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
// chrome, wine-worker-shell.ts (the DOM driver) owns the canvas/engine and
// drives the guest Worker (worker/guest-main.ts).
//
// openFile sniffs the exe header (pe.ts): Win32 PE boots here; a DOS-only MZ
// (or NE) program hands off to DOSBox's openFile — so ".exe opens the right
// machine" regardless of which app the extension routed to.

import { appWindows, loadAppModule } from "../../app-registry.ts";
import {
  showWindowGroup,
  hideWindowGroup,
  closeWindow,
  destroyWindowGroup,
} from "../../window-actions.ts";
import { mountToolkitInstanceWindow, onWindowClose } from "../../gui-app.ts";
import { alertDialog, confirmDialog, progressDialog } from "../../dialog.ts";
import { stat as vfsStat, list as vfsList, readBlob, isWritablePath } from "../../vfs/index.ts";
import { pickPath } from "../../file-picker.ts";
import { buildWineView } from "./view.ts";
import { createWineWorkerDriver } from "./wine-worker-shell.ts";
import type { WineDriver, WineBootInput } from "./wine-common.ts";
import { wineInstanceToken } from "./wine-common.ts";
import { sniffExeKind } from "./pe.ts";
import { wineDecorations } from "./settings.ts";
import { WINE_DEMOS, WINE_DEMO_GROUPS, type WineDemo } from "./catalog.ts";
import { WINE_LOCAL_DEMOS, WINE_LOCAL_DEMO_GROUPS } from "./catalog-local.ts";
import { installDemo, isInstalled, removeDemo, exePath, demoDlls } from "./demos-store.ts";
import { buildDemosView, type DemoRow, type DemosViewHandle } from "./catalog-view.ts";

/** Upstream demos + pc-local entries (PuTTY, …). Locals first so Internet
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

export function create() {
  // Live drivers for onQuit teardown (the registry drops windows before
  // toolkit hooks could reach them — same reasoning as DOSBox/ClassiCube).
  const drivers = new Set<WineDriver>();

  async function openExeEntry(entry: WineEntry, opts: WineLaunchOptions): Promise<void> {
    const name = entryName(entry);
    const blob = await readBlob(entry.path).catch(() => null);
    if (!blob) {
      await alertDialog(`Can’t read “${name}”.`, { title: "Wine" });
      return;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const kind = sniffExeKind(bytes);
    if (kind === "dos") {
      // DOS/Win16 program — DOSBox's territory. Hand the entry over.
      const dos = (await loadAppModule("dosbox")) as
        | { openFile?: (entry: WineEntry) => Promise<void> | void }
        | undefined;
      if (typeof dos?.openFile === "function") return dos.openFile(entry);
      return;
    }
    if (kind === "unknown") {
      await alertDialog(`“${name}” doesn’t look like a Windows program.`, { title: "Wine" });
      return;
    }

    const siblings = await gatherSiblings(entry);
    // The exe's own folder backs the guest C:\ (two-way mirror, DOSBox-style),
    // so saves/new files persist there and show in Filer — but only when it's
    // writable; a read-only location (a mounted disc) gets a transient C:\.
    const exeDir = String(entry.path).slice(0, String(entry.path).lastIndexOf("/"));
    const mirrorDir = exeDir && isWritablePath(exeDir) ? exeDir : undefined;
    // This window stays HIDDEN during boot (a standard progress dialog narrates
    // the phase) and BECOMES the program's first window on adoption; further
    // guest windows mount their own cb-windows from the driver. Decoration mode
    // (settings.ts) decides the framing:
    //   managed — pc's titlebar is the frame (default).
    //   native  — the guest's Win98 titlebar is the frame; mount chromeless
    //             (noTitlebar + wl-csd), matching pc's CSD Wayland clients.
    const mode = wineDecorations();
    const native = mode === "native";
    // Per-instance group so Calc + Notepad don't share one taskbar cluster /
    // z-stack, and sibling guest windows can independent-stack within it.
    const group = "wine-" + wineInstanceToken(String(entry.id ?? entry.path));
    let winRef: unknown = null;
    let instRef: WineWindowInstance | null = null;
    // The standard boot progress dialog (js/dialog.js) — created just before
    // boot, dismissed on adoption or when the window closes.
    let loading: { setMessage: (m: string) => void; close: () => void } | null = null;
    // The primary window stays HIDDEN while booting; `revealPrimary` shows it on
    // adoption. Declared here (assigned post-mount) so the driver's onAdopted
    // callback — wired at build time, before `win` exists — can reach `win`.
    let revealPrimary = () => {};
    const { win, value } = await mountToolkitInstanceWindow<WineWindowInstance>(
      {
        app: "wine",
        instanceKey: String(entry.id ?? entry.path),
        title: name,
        label: name,
        minimized: true,
        noResize: true,
        noMaximize: true,
        width: 380,
        height: 150,
        // Native mode gets no pc titlebar — the guest draws its own; its own ×
        // posts WM_CLOSE. Managed mode keeps pc's titlebar, whose × asks the
        // running program to close (WM_CLOSE — save prompts appear as their own
        // windows); the pc window only really closes when the guest window dies.
        ...(native
          ? { noTitlebar: true }
          : {
              // Force-remove via destroyWindowGroup, NOT closeWindow: closeWindow
              // re-runs this very onClose (it IS the window's _closeAction), so a
              // guest-already-gone close (requestClose() → false) would recurse
              // until the stack blows. destroyWindowGroup is the terminal remove
              // that skips the action; TOPIC_BEFORE_CLOSE (driver teardown) has
              // already fired on the closeWindow that got us here.
              onClose: (w: unknown) => {
                if (!instRef?.driver.requestClose()) destroyWindowGroup(w);
              },
            }),
      },
      (chrome) => {
        if (!native) chrome.setTitle(name + " — Wine");
        const view = buildWineView(chrome, native);
        let driver: WineDriver | undefined;
        // #594: the guest always runs in a dedicated Worker so a runaway program
        // can't freeze the tab. (The legacy main-thread runner was retired once
        // the worker path stabilized — its FS couldn't ride the sync-VFS servicer.)
        // hostEl runs synchronously — driver is assigned before build returns.
        view.withHost((el) => {
          driver = createWineWorkerDriver(
            el,
            {
              onStatus: (m) => loading?.setMessage(m),
              onAdopted: () => {
                // The guest's first window appeared: reveal this (hidden)
                // window and dismiss the boot dialog.
                revealPrimary();
                loading?.close();
                loading = null;
              },
              setTitle: (t) => chrome.setTitle(t),
              getPrimaryWin: () => winRef,
            },
            mode,
            group,
          );
        });
        return { driver: driver!, booted: false };
      },
    );
    winRef = win;
    // Native: the driver strips pc's own frame (wl-csd) on the primary window
    // when it adopts it — kept in the DOM-typed driver, not here (no-DOM gate).
    revealPrimary = () => showWindowGroup(win);
    const inst = value;
    instRef = inst;
    onWindowClose(win, () => {
      inst.driver.teardown();
      drivers.delete(inst.driver);
      loading?.close();
      loading = null;
    });
    if (!inst.booted) {
      // Fresh launch: keep the window HIDDEN and narrate the boot in a standard
      // progress dialog (indeterminate bar + Cancel). Cancel closes the window
      // → teardown. The window is revealed on adoption; a boot that never opens
      // a window is closed + explained by the driver (failWithoutWindow).
      inst.booted = true;
      drivers.add(inst.driver);
      loading = progressDialog({
        title: name,
        message: "Starting…",
        onCancel: () => void closeWindow(win),
      });
      void inst.driver
        .boot({
          name,
          bytes,
          siblings,
          mirrorDir,
          args: opts.args ?? (/\.scr$/i.test(name) ? "/s" : undefined),
          winver: opts.winver,
          dlls: opts.dlls,
        })
        .catch(() => {
          /* surfaced by the driver (failWithoutWindow / statusbar) */
        });
    } else {
      // Cache hit (re-opening the same exe): the guest's already running — just
      // bring its window back to the front.
      showWindowGroup(win);
    }
  }

  // ── "Open…" — run a local .exe from the VFS ──────────────────────────────
  async function openLocal(): Promise<void> {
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
      await alertDialog("Pick a Windows program (.exe or .scr).", { title: "Wine" });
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
      `${rows.length} programs · ${installed} installed — double-click to download & run, or Open… a local .exe`,
    );
  }

  async function runDemo(view: DemosViewHandle, demo: WineDemo): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (!(await isInstalled(demo))) {
        view.setStatus(`Downloading ${demo.label}…`);
        view.setProgress(0);
        await installDemo(demo, ({ done, total, label }) => {
          view.setProgress(Math.round((done / total) * 100));
          view.setStatus(`Downloading ${demo.label} — ${label} (${done}/${total})`);
        });
        await refreshCatalog(view);
      }
      view.setStatus(`Launching ${demo.label}…`);
      const entry = (await vfsStat(exePath(demo))) as WineEntry | null;
      if (!entry) throw new Error("installed file vanished");
      await openExeEntry(entry, {
        args: demo.args,
        winver: demo.winver,
        dlls: demoDlls(demo),
      });
      view.setStatus(`Launched ${demo.label}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      view.setStatus(`Failed: ${msg}`);
      await alertDialog(`Couldn’t get “${demo.label}” — ${msg}`, { title: "Wine" });
    } finally {
      view.setProgress(null);
      busy = false;
    }
  }

  async function removeDemoFlow(view: DemosViewHandle, demo: WineDemo): Promise<void> {
    const ok = await confirmDialog(`Move “${demo.label}” to the Trash?`, {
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
      (chrome) => {
        chrome.setTitle("Wine");
        let viewRef: DemosViewHandle | undefined;
        const view = buildDemosView(chrome, {
          groups: ALL_DEMO_GROUPS,
          onRun: (demo) => void runDemo(viewRef!, demo),
          onRemove: (demo) => void removeDemoFlow(viewRef!, demo),
          onOpen: () => void openLocal(),
        });
        viewRef = view;
        return view;
      },
    );
    showWindowGroup(win);
    void refreshCatalog(value);
  }

  function hide(): void {
    for (const w of appWindows("wine")) hideWindowGroup(w);
  }

  function isVisible(): boolean {
    return appWindows("wine").some(
      (w: unknown) =>
        !(w as { classList: { contains(name: string): boolean } }).classList.contains("minimized"),
    );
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
    },
  };
}
