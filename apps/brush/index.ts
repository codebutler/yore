// Brush — MS-Paint-style pixel editor on the sdk/gui toolkit. One window per
// open image, keyed by VFS inode (survives renames via followById). This file
// is the DOM-free lifecycle (the no-DOM gate): every yore-window uses
// `BrushWin`, the shared semantic Window policy handle. The
// toolbox/palette/status window is toolkit widgets (view.ts); the base/
// preview/cursor canvases + drawing + undo + load/save + collab canvas prep
// live in brush-window.ts as toolkit Canvas/Box composition. Pure logic is in
// brush-model.ts; collab
// transport is share.ts (a stroke-streaming binding over
// sdk/net/yorelink/internal/yorelink-doc.ts — it reads the shared `entry`); replay is
// strokes.ts. Mirrors the document-editor spine (see .claude/rules/gui-apps.md
// § "Porting a file-backed document editor").

import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { getWindowInstance, setWindowInstance } from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { buildBrushView, type BrushViewHandle, type BrushViewOpts } from "./view.ts";
import {
  createBrushDriver,
  brushWindowInstanceKey,
  type BrushEntry,
  type BrushWin,
} from "./brush-window.ts";
import { pathLabel } from "./brush-model.ts";
import type * as ShareModule from "./share.ts";
import {
  createDraft,
  markDocumentEdited,
  restoreDrafts,
  type DocumentCfg,
} from "../../sdk/system/documents/model.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

// Connection descriptor for a joining peer: yorelink/invite.ts's
// parseJoinParams() result plus the room id derived from its secret.
interface PeerDescriptor {
  roomId: string;
  secret: string;
  hostPubkey: string;
}

async function ensureParentFolders(vfs: AppFactoryContext["vfs"], path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  const home = vfs.folder("home");
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === home) continue;
    try {
      await vfs.mkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function isWinVisible(win: BrushWin): boolean {
  return !win.isMinimized() && !win.isClosed();
}

function newEntry(
  path: string | null | undefined,
  win: BrushWin,
  view: BrushViewHandle,
): BrushEntry {
  return {
    win,
    view,
    driver: null,
    id: null,
    path,
    markEdited: () => {
      markDocumentEdited(win);
    },
    baseSurface: null,
    tool: "pencil",
    size: 1,
    fg: "#000000",
    bg: "#ffffff",
    drawing: false,
    button: 0,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    draft: null,
    history: null,
    saveTimer: null,
    share: null,
    shareMod: null,
    isPeer: false,
    readOnly: false,
    shareInfo: null,
    unfollow: null,
  };
}

// Build the driver over the view's canvas Box + run its ready (loadInto +
// history).
function attachDriver(entry: BrushEntry, vfs: AppFactoryContext["vfs"]): Promise<void> {
  entry.driver = createBrushDriver(entry.view.canvasHost, entry, vfs);
  return entry.driver.ready;
}

export function create(context: AppFactoryContext) {
  const { vfs } = context;
  const retirement = new AsyncRetirement();
  let retiring = false;
  const isRetiring = () => retiring;
  const admittedStarts = new WeakSet<Promise<unknown>>();
  const stopReceipts = new WeakMap<BrushEntry, Promise<void>>();
  const closingPeers = new WeakSet<BrushEntry>();
  const peerIsRetiring = (entry: BrushEntry) =>
    isRetiring() || closingPeers.has(entry) || entry.win.isClosed();

  function ownStartup(completion: Promise<unknown>): void {
    if (admittedStarts.has(completion)) return;
    admittedStarts.add(completion);
    retirement.own(completion);
  }

  function shareStop(
    entry: BrushEntry,
    mod: Pick<typeof ShareModule, "stopSharing">,
  ): Promise<void> {
    const existing = stopReceipts.get(entry);
    if (existing) return existing;
    const stopping = mod.stopSharing(entry);
    stopReceipts.set(entry, stopping);
    return stopping;
  }

  function stopEntrySharing(entry: BrushEntry): void {
    const mod = entry.shareMod;
    if (mod) retirement.own(shareStop(entry, mod));
  }
  const liveBrushWindows = (): readonly BrushWin[] => context.windows.windows();
  const brushDocumentCfg: DocumentCfg = {
    app: "brush",
    vfs,
    type: "image",
    appLabel: "Brush",
    fileIcon: "px-image",
    folderIcon: "px-paint-brush",
    draftBody: { type: "image", creator: "brush", body: "" },
    open: (p: string) => show(p),
    save: (win) => getWindowInstance(win, brushWindowInstanceKey)?.driver?.flushSave(),
    isSharing: (win) => !!getWindowInstance(win, brushWindowInstanceKey)?.share,
    beforeClose: async (win) => {
      const entry = getWindowInstance(win, brushWindowInstanceKey);
      if (!entry) return;
      if (entry.share && entry.shareMod) await shareStop(entry, entry.shareMod);
    },
    exporter: {
      formats: ["pdf", "png"],
      async build(win, format: string) {
        const driver = getWindowInstance(win, brushWindowInstanceKey)?.driver;
        if (!driver) return null;
        if (format === "png") return driver.snapshotPng();
        const { pdfFromImageSources } = await import("../../sdk/lib/pdf.ts");
        const { width, height } = driver.canvasSize();
        return pdfFromImageSources([{ img: await driver.snapshot(), width, height }]);
      },
    },
  };

  // Sharing module is lazy — the network stack stays offline until Share.
  let _share: typeof ShareModule | null = null;
  async function shareModule(): Promise<typeof ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  // The view's click callbacks resolve the entry lazily off a holder (the
  // driver doesn't exist when the view is built), then dispatch to the driver.
  function brushViewOpts(
    getEntry: () => BrushEntry | undefined,
    { canShare }: { canShare: boolean },
  ): BrushViewOpts {
    return {
      onToolPick: (t) => getEntry()?.driver?.setTool(t),
      onSizePick: (s) => getEntry()?.driver?.setSize(s),
      onColorPick: (hex, secondary) => {
        const d = getEntry()?.driver;
        if (!d) return;
        if (secondary) d.setBg(hex);
        else d.setFg(hex);
      },
      onSwapColors: () => getEntry()?.driver?.swapColors(),
      onClear: () => getEntry()?.driver?.clearAll(),
      onUndo: () => {
        getEntry()?.history?.undo();
      },
      onRedo: () => {
        getEntry()?.history?.redo();
      },
      onFit: () => {
        getEntry()?.driver?.fitToViewport();
      },
      onSave: () => {
        const entry = getEntry();
        if (!entry?.driver) return;
        void entry.driver.flushSave().then(() => {
          entry.view.setStatus("Saved");
        });
      },
      onShare: () => {
        const entry = getEntry();
        if (entry) return onShareClick(entry);
        return;
      },
      canShare,
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  async function onShareClick(entry: BrushEntry): Promise<void> {
    if (entry.share) {
      const mod = await shareModule();
      await shareStop(entry, mod);
      return;
    }
    const starting = beginSharingHost(entry);
    ownStartup(starting);
    const link = await starting;
    if (isRetiring()) return;
    if (link) {
      const { makeShareInfo } = await import("../../sdk/net/yorelink/share.ts");
      entry.shareInfo = makeShareInfo({
        app: "brush",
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

  async function stopRetiringShare(
    entry: BrushEntry,
    mod: Pick<typeof ShareModule, "stopSharing">,
  ): Promise<void> {
    await shareStop(entry, mod);
  }

  async function beginSharingHost(entry: BrushEntry): Promise<string | null> {
    if (isRetiring()) return null;
    await entry.driver?.prepCanvas();
    if (isRetiring()) return null;
    const mod = await shareModule();
    if (isRetiring()) return null;
    stopReceipts.delete(entry);
    entry.shareMod = mod;
    let link: string | null;
    try {
      link = await mod.startHost(entry, {
        onStart: () => entry.driver?.onShareStart(mod),
        onStatus: (s) => entry.driver?.onShareStatus(s),
        onStop: () => entry.driver?.onShareStop(mod),
      });
    } catch (primary) {
      if (isRetiring()) {
        try {
          await stopRetiringShare(entry, mod);
        } catch (cleanup) {
          if (cleanup !== primary)
            throw new AggregateError([primary, cleanup], "Brush host startup and shutdown failed");
          throw cleanup;
        }
      }
      throw primary;
    }
    if (isRetiring()) {
      await stopRetiringShare(entry, mod);
      return null;
    }
    // Seed the shared board with the host's current artwork as the baseline
    // image stroke so late joiners replay it first (snapshot() resolves the
    // PNG data URL async now — the bitmap itself is captured at call time).
    const baseline = {
      strokeId: (await import("./strokes.ts")).newStrokeId(),
      tool: "image",
      color: "#ffffff",
      size: 1,
      dataURL: entry.driver ? await entry.driver.snapshot() : undefined,
    };
    if (isRetiring()) {
      await stopRetiringShare(entry, mod);
      return null;
    }
    retirement.own(mod.broadcastStroke(entry, baseline));
    return link;
  }

  async function beginSharingPeer(entry: BrushEntry, descriptor: PeerDescriptor): Promise<void> {
    if (peerIsRetiring(entry)) return;
    await entry.driver?.prepCanvas();
    if (peerIsRetiring(entry)) return;
    const mod = await shareModule();
    if (peerIsRetiring(entry)) return;
    stopReceipts.delete(entry);
    entry.shareMod = mod;
    await mod.startPeer(entry, descriptor, {
      onStatus: (s) => entry.driver?.onShareStatus(s),
      onStop: () => entry.driver?.onShareStop(mod),
    });
    // yorelink-doc.ts's startPeer (unlike startHost) doesn't fire an onStart
    // hook — a peer has no invite link to report — so kick off the cursor
    // loop directly once the join resolves, mirroring what onStart does for
    // the host path above.
    entry.driver?.onShareStart(mod);
  }

  // Peer flow: join an existing board in a fresh transient window (no file, no
  // document cfg) so the user's own files are never touched. `descriptor` is
  // { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor: PeerDescriptor): Promise<void> {
    bindLifecycleListeners();
    let entryRef: BrushEntry | undefined;
    let view: BrushViewHandle | null = null;
    const readView = () => view;
    const win = await context.windows.mount({
      app: "brush",
      title: "brush-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      minWidth: 360,
      minHeight: 260,
      width: 580,
      height: 440,
      isolated: true,
      setup(window) {
        view = buildBrushView(
          window,
          brushViewOpts(() => entryRef, { canShare: false }),
        ).handle;
      },
    });
    const peerView = readView();
    if (!peerView) throw new Error("Brush peer view was not constructed");
    const entry = newEntry(null, win, peerView);
    entry.isPeer = true;
    entry.readOnly = true;
    entry.view.setReadOnly(true);
    setWindowInstance(win, brushWindowInstanceKey, entry);
    entryRef = entry;
    const { makeShareInfo } = await import("../../sdk/net/yorelink/share.ts");
    entry.shareInfo = makeShareInfo({
      app: "brush",
      role: "peer",
      parentWin: entry.win,
      link: buildJoinUrl({
        scheme: "brush",
        secret: descriptor.secret,
        hostPubkey: descriptor.hostPubkey,
      }),
      onStop: () => {
        stopEntrySharing(entry);
      },
    });
    entry.ready = attachDriver(entry, vfs)
      .then(async () => {
        let failed = false;
        let primary: unknown;
        try {
          await beginSharingPeer(entry, descriptor);
        } catch (error) {
          failed = true;
          primary = error;
        }
        if (peerIsRetiring(entry) && entry.share && entry.shareMod) {
          const stopping = shareStop(entry, entry.shareMod);
          try {
            await stopping;
          } catch (cleanup) {
            if (failed && cleanup !== primary)
              throw new AggregateError(
                [primary, cleanup],
                "Brush peer startup and shutdown failed",
              );
            throw cleanup;
          }
        }
        if (failed) throw primary;
      })
      .catch((e: unknown) => console.error("[brush] peer join failed:", e));
    ownStartup(entry.ready);
    bindWindowLifecycle(entry);
    context.windows.show(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    if (!(url instanceof URL)) return;
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = await acceptInvite(url, "Brush");
    if (!invite || invite === "declined") return;
    await mountPeerWindow(invite);
  }

  let unbindSuspend: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (unbindSuspend) return;
    unbindSuspend = context.lifecycle.onSuspend(() => {
      for (const win of liveBrushWindows()) {
        const save = getWindowInstance(win, brushWindowInstanceKey)?.driver?.flushSave();
        if (save)
          void save.catch((error: unknown) => console.error("[brush] suspend save failed:", error));
      }
    });
  }

  function bindWindowLifecycle(entry: BrushEntry): void {
    context.windows.onBeforeClose(entry.win, () => {
      const owner = mountedEnvironmentOf(entry.win);
      if (entry.isPeer) {
        closingPeers.add(entry);
        const mod = entry.shareMod;
        if (mod) {
          const stopping = shareStop(entry, mod);
          retirement.own(stopping);
          if (owner) owner.retirement.own(stopping);
        }
      }
      entry.unfollow?.();
      entry.unfollow = null;
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      if (liveBrushWindows().length === 0) {
        const opened = await restoreDrafts(brushDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(brushDocumentCfg);
    }
    let entryStat = await vfs.stat(target).catch(() => null);
    if (!entryStat) {
      if (!vfs.isWritablePath(target)) {
        console.warn("[brush] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(vfs, target).catch(() => null);
      entryStat = await vfs.write(target, { type: "image", creator: "brush", body: "" });
    }
    const id = entryStat.id;
    const startPath = entryStat.path;
    let entryRef: BrushEntry | undefined;
    let createdView: BrushViewHandle | null = null;
    const readCreatedView = () => createdView;
    const mountedWin = await context.windows.mount({
      app: "brush",
      instanceKey: id,
      title: "brush:" + String(id),
      label: pathLabel(startPath),
      document: brushDocumentCfg,
      minimized: true,
      minWidth: 360,
      minHeight: 260,
      width: 580,
      height: 440,
      isolated: true,
      setup(window) {
        createdView = buildBrushView(
          window,
          brushViewOpts(() => entryRef, { canShare: true }),
        ).handle;
      },
    });
    if (!getWindowInstance(mountedWin, brushWindowInstanceKey)) {
      const readyView = readCreatedView();
      if (!readyView) throw new Error("Brush document view was not constructed");
      const entry = newEntry(startPath, mountedWin, readyView);
      entry.id = id;
      setWindowInstance(mountedWin, brushWindowInstanceKey, entry);
      entryRef = entry;
      await attachDriver(entry, vfs);
      wireOwnerWindow(entry);
      bindWindowLifecycle(entry);
    }
    context.windows.show(mountedWin);
  }

  // Owner-window wiring (not peer windows): the document menu's Undo/Redo +
  // "Revert to ▸", and cross-source rename following.
  function wireOwnerWindow(entry: BrushEntry): void {
    setWindowHistory(entry.win, entry.history);
    setWindowRevert(entry.win, {
      enabled: () => !entry.share && entry.path != null && vfs.isWritablePath(entry.path),
      flush: async () => {
        await entry.driver?.flushSave();
      },
      // The shared chrome records the restore as one named step before this
      // runs (document-window.ts restoreDocumentVersion).
      apply: async (options) => {
        await entry.driver?.loadInto(options);
      },
    });
    entry.unfollow = followById(vfs, entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
      },
      onGone: () => {
        entry.unfollow?.();
        entry.unfollow = null;
        context.windows.hide(entry.win);
      },
    });
  }

  function hide(): void {
    for (const win of liveBrushWindows()) {
      if (isWinVisible(win)) {
        const save = getWindowInstance(win, brushWindowInstanceKey)?.driver?.flushSave();
        if (save)
          void save.catch((error: unknown) => console.error("[brush] hide save failed:", error));
        context.windows.hide(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveBrushWindows().some(isWinVisible);
  }

  // Returns show()'s promise so the dev loop's hot rebuild (app-registry's
  // replaceAppModuleForDevelopment) can wait for the window to be fully
  // re-opened — file read, editor filled, records wired — before it acts.
  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    retiring = true;
    const windows = liveBrushWindows();
    // Capture every admitted startup before the first save can suspend quit.
    for (const win of windows) {
      const startup = getWindowInstance(win, brushWindowInstanceKey)?.ready;
      if (startup) ownStartup(startup);
    }
    const failures: unknown[] = [];
    for (const win of windows) {
      const entry = getWindowInstance(win, brushWindowInstanceKey);
      if (!entry) continue;
      try {
        await entry.driver?.flushSave();
      } catch (error) {
        failures.push(error);
      }
      try {
        if (entry.share && entry.shareMod) await shareStop(entry, entry.shareMod);
      } catch (error) {
        failures.push(error);
      }
      try {
        entry.unfollow?.();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      unbindSuspend?.();
    } catch (error) {
      failures.push(error);
    }
    unbindSuspend = null;
    try {
      await retirement.settled();
    } catch (error) {
      if (!failures.includes(error)) failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, "Brush lifecycle cleanup failed");
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
