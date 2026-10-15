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

import { Menu } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import {
  getWindowInstance,
  setWindowInstance,
} from "../../sdk/system/windows/internal/window-instance.ts";
import {
  setWindowHistory,
  setWindowRevert,
} from "../../sdk/system/windows/internal/window-policy-state.ts";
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

// Connection descriptor for a joining peer: yorelink/invite.ts's
// parseJoinParams() result plus the room id derived from its secret.
interface PeerDescriptor {
  roomId: string;
  secret: string;
  hostPubkey: string;
}

async function ensureParentFolders(vfs: AppFactoryContext["vfs"], path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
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

function newEntry(path: string | null, win: BrushWin, view: BrushViewHandle): BrushEntry {
  return {
    win,
    view,
    driver: null,
    id: null,
    path,
    markEdited: () => markDocumentEdited(win),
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
  const liveBrushWindows = (): readonly BrushWin[] => context.windows.windows();
  const brushDocumentCfg: DocumentCfg = {
    vfs,
    type: "image",
    appLabel: "Brush",
    fileIcon: "px-image",
    folderIcon: "px-paint-brush",
    draftBody: { type: "image", creator: "brush", body: "" },
    open: (p: string) => show(p),
    beforeClose: async (win) => {
      const entry = getWindowInstance(win, brushWindowInstanceKey);
      if (!entry) return;
      await entry.driver?.flushSave();
      if (entry.share && entry.shareMod) await entry.shareMod.stopSharing(entry);
    },
    exporter: {
      formats: ["pdf", "png"],
      async build(win, format: string) {
        const driver = getWindowInstance(win, brushWindowInstanceKey)?.driver;
        if (!driver) return null;
        if (format === "png") return driver.snapshotPng();
        const { pdfFromImageSources } = await import("../../sdk/platform/vendors/pdf-export.ts");
        const { width, height } = driver.canvasSize();
        return pdfFromImageSources([{ img: await driver.snapshot(), width, height }]);
      },
    },
    extraMenuItems: (win) => {
      const entry = getWindowInstance(win, brushWindowInstanceKey);
      return [
        new Menu().separator(),
        new Menu(entry?.share ? "Stop YoreLink" : "YoreLink…").onClick(() => {
          if (entry) void onShareClick(entry);
        }),
      ];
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
  function brushViewOpts(getEntry: () => BrushEntry | undefined): BrushViewOpts {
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
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  async function onShareClick(entry: BrushEntry): Promise<void> {
    if (entry.share) {
      const mod = await shareModule();
      await mod.stopSharing(entry);
      return;
    }
    const link = await beginSharingHost(entry);
    if (link) {
      const { makeShareInfo } = await import("../../sdk/net/yorelink/share.ts");
      entry.shareInfo = makeShareInfo({
        app: "brush",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => entry.shareMod?.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  async function beginSharingHost(entry: BrushEntry): Promise<string | null> {
    await entry.driver?.prepCanvas();
    const mod = await shareModule();
    entry.shareMod = mod;
    const link = await mod.startHost(entry, {
      onStart: () => entry.driver?.onShareStart(mod),
      onStatus: (s) => entry.driver?.onShareStatus(s),
      onStop: () => entry.driver?.onShareStop(mod),
    });
    // Seed the shared board with the host's current artwork as the baseline
    // image stroke so late joiners replay it first (snapshot() resolves the
    // PNG data URL async now — the bitmap itself is captured at call time).
    mod.broadcastStroke(entry, {
      strokeId: (await import("./strokes.ts")).newStrokeId(),
      tool: "image",
      color: "#ffffff",
      size: 1,
      dataURL: entry.driver ? await entry.driver.snapshot() : undefined,
    });
    return link;
  }

  async function beginSharingPeer(entry: BrushEntry, descriptor: PeerDescriptor): Promise<void> {
    await entry.driver?.prepCanvas();
    const mod = await shareModule();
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
    const win = await context.windows.mount({
      app: "brush",
      title: "brush-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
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
          brushViewOpts(() => entryRef),
        );
      },
    });
    if (!view) throw new Error("Brush peer view was not constructed");
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    entry.readOnly = true;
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
      onStop: () => entry.shareMod?.stopSharing(entry),
    });
    entry.ready = attachDriver(entry, vfs)
      .then(() => beginSharingPeer(entry, descriptor))
      .catch((e) => console.error("[brush] peer join failed:", e));
    bindWindowLifecycle(entry);
    context.windows.show(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    if (!(url instanceof URL)) return;
    const { parseJoinParams, roomIdForSecret } = await import("../../sdk/net/yorelink/invite.ts");
    const params = parseJoinParams(url);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let unbindSuspend: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (unbindSuspend) return;
    unbindSuspend = context.lifecycle.onSuspend(() => {
      for (const win of liveBrushWindows()) {
        const save = getWindowInstance(win, brushWindowInstanceKey)?.driver?.flushSave();
        if (save) void save.catch((error) => console.error("[brush] suspend save failed:", error));
      }
    });
  }

  function bindWindowLifecycle(entry: BrushEntry): void {
    context.windows.onBeforeClose(entry.win, () => {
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
    const id = entryStat.id!;
    const startPath = entryStat.path!;
    let entryRef: BrushEntry | undefined;
    let createdView: BrushViewHandle | null = null;
    const mountedWin = await context.windows.mount({
      app: "brush",
      instanceKey: id,
      title: "brush:" + id,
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
          brushViewOpts(() => entryRef),
        );
      },
    });
    if (!getWindowInstance(mountedWin, brushWindowInstanceKey)) {
      if (!createdView) throw new Error("Brush document view was not constructed");
      const entry = newEntry(startPath, mountedWin, createdView);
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
      enabled: () => !entry.share && vfs.isWritablePath(entry.path!),
      flush: async () => {
        await entry.driver?.flushSave();
      },
      // The shared chrome records the restore as one named step before this
      // runs (document-window.ts restoreDocumentVersion).
      apply: async () => {
        await entry.driver?.loadInto();
      },
    });
    entry.unfollow = followById(vfs, entry.id as string, {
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
        if (save) void save.catch((error) => console.error("[brush] hide save failed:", error));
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
  function openFile(entry: { path?: string }): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    const failures: unknown[] = [];
    for (const win of liveBrushWindows()) {
      const entry = getWindowInstance(win, brushWindowInstanceKey);
      if (!entry) continue;
      try {
        await entry.driver?.flushSave();
      } catch (error) {
        failures.push(error);
      }
      try {
        if (entry.share && entry.shareMod) await entry.shareMod.stopSharing(entry);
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
    if (failures.length) throw new AggregateError(failures, "Brush lifecycle cleanup failed");
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
