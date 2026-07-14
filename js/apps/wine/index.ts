// Wine — runs Windows 98 (Win32 PE) executables via the vendored
// wine-assembly interpreter. DOM-free lifecycle (the no-DOM gate): view.ts
// builds the chrome, wine-window.ts (the DOM driver) owns the canvas/engine.
// One window per exe (instanceKey by inode) — each is its own guest desktop
// with an isolated interpreter instance.
//
// openFile sniffs the exe header (pe.ts): Win32 PE boots here; a DOS-only MZ
// (or NE) program hands off to DOSBox's openFile — so ".exe opens the right
// machine" regardless of which app the extension routed to. Wine Demos
// launches through the published `openExe(path, opts)` intent, which carries
// the catalog's per-app hints (args / winver / extra DLLs).

import { appWindows, loadAppModule } from "../../app-registry.js";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../window-actions.js";
import { mountToolkitInstanceWindow, onWindowClose } from "../../gui-app.ts";
import { alertDialog } from "../../dialog.js";
import { stat as vfsStat, list as vfsList, readBlob } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { buildWineView } from "./view.ts";
import { createWineDriver, type WineDriver, type WineBootInput } from "./wine-window.ts";
import { sniffExeKind } from "./pe.ts";
import { wineDecorations } from "./settings.ts";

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

function entryName(entry: any): string {
  return String(entry?.origName || entry?.name || "app.exe");
}

// Read the exe's folder (recursively, capped) into guest-VFS material.
async function gatherSiblings(entry: any): Promise<WineBootInput["siblings"]> {
  const out: WineBootInput["siblings"] = [];
  const dir = String(entry.path).slice(0, String(entry.path).lastIndexOf("/"));
  if (!dir) return out;
  let total = 0;
  async function walk(path: string, prefix: string, depth: number): Promise<void> {
    if (depth > MAX_SIBLING_DEPTH) return;
    let entries: any[] = [];
    try {
      entries = await vfsList(path);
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

  async function openExeEntry(entry: any, opts: WineLaunchOptions): Promise<void> {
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
      const dos: any = await loadAppModule("dosbox");
      if (typeof dos?.openFile === "function") return dos.openFile(entry);
      return;
    }
    if (kind === "unknown") {
      await alertDialog(`“${name}” doesn’t look like a Windows program.`, { title: "Wine" });
      return;
    }

    const siblings = await gatherSiblings(entry);
    // This window starts as a small boot panel and BECOMES the program's first
    // window on adoption; further guest windows mount their own cb-windows from
    // the driver. Decoration mode (settings.ts) decides the framing:
    //   managed — pc's titlebar is the frame (default).
    //   native  — the guest's Win98 titlebar is the frame; mount chromeless
    //             (noTitlebar + wl-csd), matching pc's CSD Wayland clients.
    const mode = wineDecorations();
    const native = mode === "native";
    let winRef: unknown = null;
    let instRef: WineWindowInstance | null = null;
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
              onClose: (w: unknown) => {
                if (!instRef?.driver.requestClose()) closeWindow(w);
              },
            }),
      },
      (chrome) => {
        if (!native) chrome.setTitle(name + " — Wine");
        const view = buildWineView(chrome, native);
        let driver: WineDriver | undefined;
        // hostEl runs synchronously — driver is assigned before build returns.
        view.withHost((el) => {
          driver = createWineDriver(
            el,
            {
              onStatus: (m) => view.setStatus(m),
              setStatusVisible: (v) => view.setStatusVisible(v),
              setTitle: (t) => chrome.setTitle(t),
              getPrimaryWin: () => winRef,
            },
            mode,
          );
        });
        return { driver: driver!, booted: false };
      },
    );
    winRef = win;
    // Native: the driver strips pc's own frame (wl-csd) on the primary window
    // when it adopts it — kept in the DOM-typed driver, not here (no-DOM gate).
    showWindowGroup(win);
    const inst = value;
    instRef = inst;
    onWindowClose(win, () => {
      inst.driver.teardown();
      drivers.delete(inst.driver);
    });
    if (!inst.booted) {
      // Cache hits (re-opening the same exe) just refocus the running guest.
      inst.booted = true;
      drivers.add(inst.driver);
      void inst.driver
        .boot({
          name,
          bytes,
          siblings,
          args: opts.args ?? (/\.scr$/i.test(name) ? "/s" : undefined),
          winver: opts.winver,
          dlls: opts.dlls,
        })
        .catch(() => {
          /* surfaced in the statusbar by the driver */
        });
    }
  }

  async function show(): Promise<void> {
    // Start-menu launch: no file yet — ask for one.
    const path = await pickPath({
      title: "Run Windows Program",
      mode: "file",
      startPath: "/Home",
      okLabel: "Run",
    });
    if (!path || typeof path !== "string") return;
    const entry: any = await vfsStat(path);
    if (!entry) return;
    if (!/\.(exe|scr)$/i.test(entryName(entry))) {
      await alertDialog("Pick a Windows program (.exe or .scr).", { title: "Wine" });
      return;
    }
    await openExeEntry(entry, {});
  }

  function hide(): void {
    for (const w of appWindows("wine")) hideWindowGroup(w);
  }

  function isVisible(): boolean {
    return appWindows("wine").some((w: any) => !w.classList.contains("minimized"));
  }

  return {
    show,
    hide,
    isVisible,
    openFile: (entry: any) => openExeEntry(entry, {}),
    /** Published intent (Wine Demos): run an exe by VFS path with hints. */
    async openExe(path: string, opts: WineLaunchOptions = {}): Promise<void> {
      const entry: any = await vfsStat(path);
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
