// Brush — MS-Paint-style pixel editor on the sdk/gui toolkit. One window per
// open image, keyed by VFS inode (survives renames via followById). This file
// is the DOM-free lifecycle (the no-DOM gate): every yore-window uses
// `BrushWin`, the shared DocWin-based semantic policy handle. The
// toolbox/palette/status window is toolkit widgets (view.ts); the base/
// preview/cursor canvases + drawing + undo + load/save + collab canvas prep
// live in brush-window.ts as toolkit Canvas/Box composition. Pure logic is in
// brush-model.ts; collab
// transport is share.ts (a stroke-streaming binding over
// sdk/net/yorelink/internal/yorelink-doc.ts — it reads the shared `entry`); replay is
// strokes.ts. Mirrors the document-editor spine (see .claude/rules/gui-apps.md
// § "Porting a file-backed document editor").

import { Menu } from "../../sdk/gui/toolkit.ts";
import {
  stat as vfsStat,
  mkdir as vfsMkdir,
  write as vfsWrite,
  isWritablePath,
} from "../../sdk/system/files.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import {
  mountToolkitInstanceWindow,
  mountToolkitWindow,
  onAppWindowClose,
} from "../../sdk/system/windows/toolkit-app.ts";
import { onPageHide } from "../../sdk/platform/lifecycle.ts";
import {
  getWindowInstance,
  setWindowInstance,
} from "../../sdk/system/windows/internal/window-instance.ts";
import {
  setWindowHistory,
  setWindowRevert,
} from "../../sdk/system/windows/internal/window-policy-state.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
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
import type { DocumentCfg } from "../../sdk/system/documents.ts";

// Connection descriptor for a joining peer: yorelink/invite.ts's
// parseJoinParams() result plus the room id derived from its secret.
interface PeerDescriptor {
  roomId: string;
  secret: string;
  hostPubkey: string;
}

async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function liveBrushWindows(): BrushWin[] {
  return getAllInstanceWindows("brush");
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
    baseEditor: null,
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
function attachDriver(entry: BrushEntry): Promise<void> {
  entry.driver = createBrushDriver(entry.view.canvasHost, entry);
  return entry.driver.ready;
}

export function create() {
  const brushDocumentCfg: DocumentCfg = {
    type: "image",
    appLabel: "Brush",
    fileIcon: "px-image",
    folderIcon: "px-paint-brush",
    draftBody: { type: "image", creator: "brush", body: "" },
    open: (p: string) => show(p),
    exporter: {
      formats: ["pdf", "png"],
      async build(win, format: string) {
        const driver = getWindowInstance(win, brushWindowInstanceKey)?.driver;
        if (!driver) return null;
        if (format === "png") return driver.snapshot();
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
    entry.driver?.prepCanvas();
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
    entry.driver?.prepCanvas();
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
    const { win, value } = await mountToolkitWindow(
      {
        app: "brush",
        title: "brush-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        minWidth: 360,
        minHeight: 260,
        width: 580,
        height: 440,
        isolated: true,
      },
      (window) =>
        buildBrushView(
          window,
          brushViewOpts(() => entryRef),
        ),
    );
    const view = value as BrushViewHandle;
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    entry.readOnly = true;
    setWindowInstance(win, brushWindowInstanceKey, entry);
    entryRef = entry;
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
    entry.ready = attachDriver(entry)
      .then(() => beginSharingPeer(entry, descriptor))
      .catch((e) => console.error("[brush] peer join failed:", e));
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    if (!(url instanceof URL)) return;
    const { parseJoinParams, roomIdForSecret } = await import("../../sdk/net/yorelink/invite.ts");
    const params = parseJoinParams(url);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("brush", (w) => {
      const entry = getWindowInstance(w, brushWindowInstanceKey);
      if (!entry) return;
      if (entry.share && entry.shareMod) entry.shareMod.stopSharing(entry);
      entry.driver?.flushSave();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
    });
    unbindPageHide = onPageHide(() => {
      for (const win of liveBrushWindows())
        getWindowInstance(win, brushWindowInstanceKey)?.driver?.flushSave();
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../sdk/system/documents.ts");
      if (getAllInstanceWindows("brush").length === 0) {
        const opened = await restoreDrafts(brushDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(brushDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[brush] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { type: "image", creator: "brush", body: "" });
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;
    let entryRef: BrushEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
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
      },
      (window) =>
        buildBrushView(
          window,
          brushViewOpts(() => entryRef),
        ),
    );
    const mountedWin = win;
    if (!getWindowInstance(mountedWin, brushWindowInstanceKey)) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      setWindowInstance(mountedWin, brushWindowInstanceKey, entry);
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    showWindowGroup(mountedWin);
  }

  // Owner-window wiring (not peer windows): the document menu's Undo/Redo +
  // "Revert to ▸", and cross-source rename following.
  function wireOwnerWindow(entry: BrushEntry): void {
    setWindowHistory(entry.win, entry.history);
    setWindowRevert(entry.win, {
      enabled: () => !entry.share && isWritablePath(entry.path!),
      flush: async () => {
        await entry.driver?.flushSave();
      },
      // The shared chrome records the restore as one named step before this
      // runs (document-window.ts restoreDocumentVersion).
      apply: async () => {
        await entry.driver?.loadInto();
      },
    });
    entry.unfollow = followById(entry.id as string, {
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
    for (const win of liveBrushWindows()) {
      if (isWinVisible(win)) {
        getWindowInstance(win, brushWindowInstanceKey)?.driver?.flushSave();
        hideWindowGroup(win);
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

  function onQuit(): void {
    for (const win of liveBrushWindows()) {
      const entry = getWindowInstance(win, brushWindowInstanceKey);
      if (!entry) continue;
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.share && entry.shareMod) {
        try {
          entry.shareMod.stopSharing(entry);
        } catch {
          /* ignore */
        }
      }
    }
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    unbindPageHide?.();
    unbindPageHide = null;
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
