// Burst — vector + bitmap graphics studio (Fireworks-inspired), on the sdk/gui
// toolkit. One window per open `burst` file, keyed by VFS inode (survives
// renames via followById). This file is the DOM-free lifecycle (the no-DOM
// gate): every app window is the semantic `Window` object returned by the
// toolkit mount API. The controller uses only its typed window operations —
// never a real DOM type, same posture as text/paint/slide. The
// tool toolbox / symbol banner / statusbar window (view.ts), vector canvas,
// and Properties/Layers rail (panels.ts) are toolkit widgets. The controller
// exchanges only scene values and semantic events with the vector canvas.
// Pure data + geometry is model.js; serialize.js/boolean.js/share.js stay
// .js. Vector export is a capability of the renderer-owned canvas.
// Mirrors the document-editor spine (see .claude/rules/gui-apps.md §
// "Porting a file-backed document editor").

import {
  stat as vfsStat,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
  folder,
} from "../../sdk/system/files.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import {
  mountToolkitInstanceWindow,
  mountToolkitWindow,
  onAppWindowClose,
} from "../../sdk/system/windows/toolkit-app.ts";
import {
  buildDocumentHistoryPanel,
  setDocumentHistoryHost,
} from "../../sdk/system/documents/history.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { buildBurstView, type BurstViewHandle, type BurstViewOpts } from "./view.ts";
import {
  createBurstDriver,
  type BurstEntry,
  type BurstWin,
  type BurstShareModule,
  burstWindowInstanceKey,
} from "./burst-window.ts";
import type { BurstShareStatus, BurstShareEntry } from "./share.ts";
import type * as Share from "./share.ts";
import { getWindowInstance, setWindowInstance } from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import type { DocumentCfg } from "../../sdk/system/documents.ts";
import { saveForQuit } from "../../sdk/system/documents/model.ts";
import { DOC_MAX_SIZE, DOC_MIN_SIZE } from "./model.ts";

// burst-window.ts's `BurstShareModule`/`BurstEntry` and share.ts's own
// module-namespace/`BurstShareEntry` are each narrower, independently-typed
// views of the same runtime objects (one per owning module's needs) — cast
// at this seam, same posture as panels.ts's asModelArg family.
function asShareEntry(entry: BurstEntry): BurstShareEntry {
  return entry as unknown as BurstShareEntry;
}
function asShareModule(mod: typeof Share): BurstShareModule {
  return mod as unknown as BurstShareModule;
}

async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  const home = folder("home");
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === home) continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function liveBursts(): BurstWin[] {
  return getAllInstanceWindows("burst");
}
function isWinVisible(win: BurstWin): boolean {
  return !win.isMinimized() && !win.isClosed();
}

function pathLabel(path: string | null | undefined): string {
  if (path == null) throw new TypeError("Burst file metadata has no path");
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Burst";
}

function newEntry(
  path: string | null | undefined,
  win: BurstWin,
  view: BurstViewHandle,
): BurstEntry {
  return {
    win,
    view,
    driver: null,
    path,
    id: null,
    // The driver fills this after its asynchronous file read.
    doc: null,
    panels: null,
    saves: null,
    tool: "select",
    snap: true,
    selectedId: null,
    selectedIds: new Set(),
    activeLayerId: null,
    saveTimer: null,
    history: null,
    unfollow: null,
    drag: null,
    marquee: null,
    pen: null,
    editing: null,
    symbolEdit: null,
    share: null,
    shareMod: null,
    shareInfo: null,
    readOnly: false,
    isPeer: false,
    serializeDoc: null,
  };
}

// Bind the controller to the view's vector canvas and rail, then load the
// document and initialize panels/history.
function attachDriver(entry: BurstEntry): Promise<void> {
  entry.driver = createBurstDriver(
    {
      artboard: entry.view.artboard,
      canvas: entry.view.canvas,
      props: entry.view.propsHost,
      layers: entry.view.layersHost,
      layerTools: entry.view.layerToolsHost,
    },
    entry,
  );
  return entry.driver.ready;
}

function observeBurstFailure(completion: Promise<unknown>, label: string): void {
  void completion.then(undefined, async (error: unknown) => {
    const logger: { error(...args: unknown[]): unknown } = console;
    try {
      await logger.error(label, error);
    } catch {
      // A failed diagnostic sink must not create a detached rejection.
    }
  });
}

function flushEntry(entry: BurstEntry): void {
  const owner = mountedEnvironmentOf(entry.win);
  const saving = entry.driver?.flushSave();
  if (!saving) return;
  if (owner) owner.retirement.own(saving);
  else observeBurstFailure(saving, "[burst] detached save failed:");
}

function stopEntrySharing(entry: BurstEntry): void {
  const owner = mountedEnvironmentOf(entry.win);
  const stopping = entry.shareMod?.stopSharing(entry);
  if (!stopping) return;
  if (owner) owner.retirement.own(stopping);
  else observeBurstFailure(stopping, "[burst] leaving session failed:");
}

export function create() {
  const burstDocumentCfg: DocumentCfg = {
    app: "burst",
    type: "burst",
    appLabel: "Burst",
    fileIcon: "px-shapes",
    folderIcon: "px-zap",
    draftBody: { type: "burst", creator: "burst", body: "" },
    open: (p: string) => show(p),
    save: (win) => {
      const driver = getWindowInstance(win, burstWindowInstanceKey)?.driver;
      driver?.exitSymbolEdit();
      return driver?.flushSave();
    },
    isSharing: (win) => !!getWindowInstance(win, burstWindowInstanceKey)?.share,
    stopSharing: (win) => {
      const entry = getWindowInstance(win, burstWindowInstanceKey);
      if (!entry?.share || !entry.shareMod) return;
      // The others get the symbol that is still open, too.
      entry.driver?.exitSymbolEdit();
      return entry.shareMod.stopSharing(entry);
    },
    exporter: {
      formats: ["png", "svg"],
      async build(win: BurstWin, format: string) {
        const entry = getWindowInstance(win, burstWindowInstanceKey);
        if (!entry?.driver?.getDoc()) return null;
        return format === "png" ? entry.driver.exportPng({ scale: 2 }) : entry.driver.exportSvg();
      },
    },
  };

  // The sharing module is lazy — the network stack stays offline until Collab.
  let _share: typeof Share | null = null;
  async function shareModule(): Promise<typeof Share> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  // The view's callbacks resolve the entry lazily off a holder (the driver
  // doesn't exist yet when the view is built), then dispatch to the driver.
  function burstViewOpts(
    getEntry: () => BurstEntry | undefined,
    { canShare }: { canShare: boolean },
  ): BurstViewOpts {
    return {
      onToolPick: (t) => getEntry()?.driver?.pickTool(t),
      onSnapToggle: () => getEntry()?.driver?.toggleSnap(),
      onGridToggle: () => getEntry()?.driver?.toggleGrid(),
      onPlace: () => getEntry()?.driver?.placeImage(),
      onExitSymbol: () => getEntry()?.driver?.exitSymbolEdit(),
      onDelete: () => getEntry()?.driver?.deleteSelection(),
      onDuplicate: () => getEntry()?.driver?.duplicateSelection(),
      onFlip: (axis) => getEntry()?.driver?.flipSelection(axis),
      onCopy: () => getEntry()?.driver?.copySelection(),
      onCut: () => getEntry()?.driver?.cutSelection(),
      onPaste: () => getEntry()?.driver?.pasteClipboard(),
      onGroup: () => getEntry()?.driver?.groupSelection(),
      onUngroup: () => getEntry()?.driver?.ungroupSelection(),
      onReorder: (where) => getEntry()?.driver?.reorderSelection(where),
      onSelectAll: () => getEntry()?.driver?.selectAll(),
      onUndo: () => getEntry()?.driver?.undo(),
      onRedo: () => getEntry()?.driver?.redo(),
      onZoomIn: () => getEntry()?.driver?.zoomIn(),
      onZoomOut: () => getEntry()?.driver?.zoomOut(),
      onZoomSet: (z) => getEntry()?.driver?.setZoom(z),
      onZoomFit: () => getEntry()?.driver?.zoomFit(),
      onFillColor: (color) => getEntry()?.driver?.setFillColor(color),
      onStrokeColor: (color) => getEntry()?.driver?.setStrokeColor(color),
      onSwapColors: () => getEntry()?.driver?.swapColors(),
      onShare: () => {
        const entry = getEntry();
        if (entry) return onShareClick(entry);
        return;
      },
      canShare,
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
      onDocResize: (change) => getEntry()?.driver?.resizeDoc(change),
      docMin: DOC_MIN_SIZE,
      docMax: DOC_MAX_SIZE,
      historyPanel: (window) => buildDocumentHistoryPanel(window),
    };
  }

  // ── Collab ────────────────────────────────────────────────────────────────
  async function onShareClick(entry: BurstEntry): Promise<void> {
    if (entry.share) {
      await (await shareModule()).stopSharing(asShareEntry(entry));
      return;
    }
    const mod = await shareModule();
    entry.shareMod = asShareModule(mod);
    const link = await mod.startHost(asShareEntry(entry), {
      onStatus: (s: BurstShareStatus) => {
        onShareStatus(entry, s);
      },
      onStop: () => {
        onShareStop(entry);
      },
    });
    entry.view.setSharing(!!entry.share);
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "burst",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => {
          stopEntrySharing(entry);
        },
      });
      await entry.shareInfo.open();
    }
  }

  // Forward the WHOLE status payload to the chip + info dialog — never
  // destructure-and-rebuild (drops hostDocName/participants).
  function onShareStatus(entry: BurstEntry, s: BurstShareStatus): void {
    entry.view.setShareStatus(s);
    entry.shareInfo?.update(s);
    if (s.role !== "peer") return;
    // Peer windows have no file — title them with the host's document name.
    if (s.hostDocName) entry.win.title(s.hostDocName);
  }

  function onShareStop(entry: BurstEntry): void {
    entry.shareMod = null;
    entry.view.setSharing(false);
    entry.view.clearShareStatus();
    try {
      entry.shareInfo?.close();
    } catch {
      /* ignore */
    }
    entry.shareInfo = null;
    if (entry.isPeer) {
      try {
        entry.win.visible(false);
      } catch {
        /* ignore */
      }
      hideWindowGroup(entry.win);
    }
  }

  // Peer flow: join an existing session in a fresh transient, read-only window
  // (no file, no document cfg) so the user's own files are never touched.
  async function mountPeerWindow(descriptor: {
    roomId: string;
    secret: string;
    hostPubkey: string;
  }): Promise<void> {
    bindLifecycleListeners();
    let entryRef: BurstEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "burst",
        title: "burst-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        minWidth: 420,
        minHeight: 300,
        width: 760,
        height: 560,
        isolated: true,
      },
      (window): BurstViewHandle =>
        buildBurstView(
          window,
          burstViewOpts(() => entryRef, { canShare: false }),
        ),
    );
    const view = value as BurstViewHandle;
    // History is a dock panel here: the document menu shows it in place.
    setDocumentHistoryHost(win, () => view.dock.show("history"));
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    entry.readOnly = true;
    setWindowInstance(win, burstWindowInstanceKey, entry);
    entryRef = entry;
    entry.ready = attachDriver(entry)
      .then(async () => {
        const mod = await shareModule();
        entry.shareMod = asShareModule(mod);
        entry.shareInfo = makeShareInfo({
          app: "burst",
          role: "peer",
          parentWin: entry.win,
          link: buildJoinUrl({
            scheme: "burst",
            secret: descriptor.secret,
            hostPubkey: descriptor.hostPubkey,
          }),
          onStop: () => {
            stopEntrySharing(entry);
          },
        });
        await mod.startPeer(asShareEntry(entry), descriptor, {
          onStatus: (s: BurstShareStatus) => {
            onShareStatus(entry, s);
          },
          onStop: () => {
            onShareStop(entry);
          },
          onDoc: (docStr: string) => entry.driver?.applyRemoteDoc(docStr),
        });
      })
      .catch((e: unknown) => console.error("[burst] peer join failed:", e));
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    if (!(url instanceof URL)) return;
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = await acceptInvite(url, "Burst");
    if (!invite || invite === "declined") return;
    await mountPeerWindow(invite);
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("burst", (win) => {
      const entry = getWindowInstance(win, burstWindowInstanceKey);
      if (!entry) return;
      if (entry.share) stopEntrySharing(entry);
      flushEntry(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
    });
    unbindPageHide = onPageHide(() => {
      for (const win of liveBursts()) {
        const entry = getWindowInstance(win, burstWindowInstanceKey);
        if (entry) flushEntry(entry);
      }
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../sdk/system/documents.ts");
      if (liveBursts().length === 0) {
        const opened = await restoreDrafts(burstDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(burstDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[burst] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { type: "burst", creator: "burst", body: "" });
    }
    const id = entryStat.id;
    const startPath = entryStat.path;
    let entryRef: BurstEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow<BurstViewHandle>(
      {
        app: "burst",
        instanceKey: id,
        title: "burst:" + String(id),
        label: pathLabel(startPath),
        document: burstDocumentCfg,
        minimized: true,
        minWidth: 420,
        minHeight: 300,
        width: 760,
        height: 560,
        isolated: true,
      },
      (window): BurstViewHandle =>
        buildBurstView(
          window,
          burstViewOpts(() => entryRef, { canShare: true }),
        ),
    );
    const mountedWin = win;
    // History is a dock panel here: the document menu shows it in place.
    setDocumentHistoryHost(win, () => view.dock.show("history"));
    if (!getWindowInstance(mountedWin, burstWindowInstanceKey)) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      setWindowInstance(mountedWin, burstWindowInstanceKey, entry);
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    showWindowGroup(mountedWin);
  }

  // Owner-window wiring (not peer windows): the document menu's Undo/Redo +
  // "Revert to ▸", and cross-source rename following. (The history policy also gets
  // reassigned by the driver on symbol enter/exit — a scratch undo stack.)
  function wireOwnerWindow(entry: BurstEntry): void {
    setWindowHistory(entry.win, entry.driver?.getHistory() ?? null);
    setWindowRevert(entry.win, {
      enabled: () => !entry.share && entry.path != null && isWritablePath(entry.path),
      flush: () => entry.driver?.flushSave(),
      apply: (options) => entry.driver?.revertApply(options),
    });
    entry.unfollow = followById(browserVfs, entry.id as string, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
      },
      onGone: () => {
        entry.unfollow?.();
        hideWindowGroup(entry.win);
      },
    });
  }

  function hide(): void {
    for (const win of liveBursts()) {
      if (isWinVisible(win)) {
        const entry = getWindowInstance(win, burstWindowInstanceKey);
        if (entry) flushEntry(entry);
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveBursts().some(isWinVisible);
  }

  // Returns show()'s promise so the dev loop's hot rebuild (app-registry's
  // replaceAppModuleForDevelopment) can wait for the window to be fully
  // re-opened — file read, editor filled, records wired — before it acts.
  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    const saving = saveForQuit(liveBursts(), burstDocumentCfg);
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    unbindPageHide?.();
    unbindPageHide = null;
    await saving;
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}

import * as browserVfs from "../../sdk/system/files.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
