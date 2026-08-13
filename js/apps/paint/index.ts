// Paint — MS-Paint-style pixel editor on the sdk/gui toolkit. One window per
// open image, keyed by VFS inode (survives renames via followById). This file
// is the DOM-free lifecycle (the no-DOM gate): every yore-window handle is typed
// `unknown` (never introspected as a DOM element) and narrowed to a local
// structural `WinHandle` at each point of use, the same opaque-handle posture
// as text/page towards a DOM boundary — just spelled with a real type instead
// of `any`. The toolbox/palette/status chrome is toolkit widgets (view.ts);
// the base/preview/cursor canvases + drawing + undo + load/save + collab
// canvas prep live in the paint-window.ts DOM driver behind a single
// `.hostEl()` host. Pure logic is in paint-model.ts; collab transport is
// share.ts (a stroke-streaming binding over js/yorelink/yorelink-doc.ts — it
// reads the shared `entry`); replay is strokes.ts, a DOM-typed driver
// alongside paint-window.ts. Mirrors the document-editor spine (see
// .claude/rules/gui-apps.md § "Porting a file-backed document editor").

import {
  stat as vfsStat,
  mkdir as vfsMkdir,
  write as vfsWrite,
  isWritablePath,
} from "../../vfs/index.ts";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.ts";
import { on as busOn } from "../../bus.ts";
import { getAllInstanceWindows } from "../../app-mount.ts";
import { mountToolkitInstanceWindow, mountToolkitWindow } from "../../gui-app.ts";
import { makeShareInfo } from "../../yorelink/share-dialogs.ts";
import { buildJoinUrl } from "../../yorelink/invite.ts";
import { followById } from "../../follow-by-id.ts";
import { buildPaintView, type PaintViewHandle, type PaintViewOpts } from "./view.ts";
import { createPaintDriver, bindPageHide, type PaintEntry, type PaintWin } from "./paint-window.ts";
import { pathLabel } from "./paint-model.ts";

// Minimal, DOM-lib-independent view of the members this DOM-free lifecycle
// file touches on a yore-window element — same posture as text/page towards
// the DOM boundary, spelled with a real type instead of `any`.
interface WinHandle {
  classList: { contains(name: string): boolean };
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  setTitle(label: string): void;
  _instance?: PaintEntry;
}

// The lazily-imported collab module (./share.ts), typed off its own exports
// rather than duplicating yorelink/yorelink-doc.ts's unexported hook/status
// shapes — same `typeof import(...)` pattern as js/apps/page's share module.
type ShareModule = typeof import("./share.ts");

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

function livePaints(): unknown[] {
  return getAllInstanceWindows("paint");
}
function isWinVisible(win: unknown): boolean {
  const w = win as WinHandle;
  return !w.classList.contains("minimized") && !w.dataset.closed;
}

function newEntry(path: string | null, win: unknown, view: PaintViewHandle): PaintEntry {
  return {
    win: win as PaintWin,
    view,
    driver: null,
    id: null,
    path,
    base: null,
    baseCtx: null,
    preview: null,
    previewCtx: null,
    cursors: null,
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

// Build the driver over the view's canvas host + run its ready (loadInto +
// history). The view hands its canvas-wrap element straight to the driver.
function attachDriver(entry: PaintEntry): Promise<void> {
  // The host handle is TYPED (`HostEl`), so it no longer needs to be parked in
  // an `unknown` local on the way to the driver — build inside the handout,
  // which is also where the handle is guaranteed to exist.
  entry.view.withCanvasHost((el) => {
    entry.driver = createPaintDriver(el, entry);
  });
  if (!entry.driver) throw new Error("paint: the view exposed no canvas host");
  return entry.driver.ready;
}

export function create() {
  const paintDocumentCfg = {
    type: "image",
    appLabel: "Paint",
    fileIcon: "px-image",
    folderIcon: "px-paint-brush",
    draftBody: { type: "image", creator: "paint", body: "" },
    open: (p: string) => show(p),
    exporter: {
      formats: ["pdf", "png"],
      async build(win: unknown, format: string) {
        const base = (win as WinHandle)._instance?.base;
        if (!base) return null;
        if (format === "png") return base.toDataURL("image/png");
        const { pdfFromImageSources } = await import("../../export-pdf.ts");
        return pdfFromImageSources([{ img: base, width: base.width, height: base.height }]);
      },
    },
    extraMenuItems: (win: unknown) => {
      const entry = (win as WinHandle)._instance;
      return [
        { type: "separator" },
        {
          label: entry?.share ? "Stop YoreLink" : "YoreLink…",
          action: () => entry && onShareClick(entry),
        },
      ];
    },
  };

  // Sharing module is lazy — the network stack stays offline until Share.
  let _share: ShareModule | null = null;
  async function shareModule(): Promise<ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  // The view's click callbacks resolve the entry lazily off a holder (the
  // driver doesn't exist when the view is built), then dispatch to the driver.
  function paintViewOpts(getEntry: () => PaintEntry | undefined): PaintViewOpts {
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

  async function onShareClick(entry: PaintEntry): Promise<void> {
    if (entry.share) {
      const mod = await shareModule();
      await mod.stopSharing(entry);
      return;
    }
    const link = await beginSharingHost(entry);
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "paint",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => entry.shareMod?.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  async function beginSharingHost(entry: PaintEntry): Promise<string | null> {
    entry.driver?.prepCanvas();
    const mod = await shareModule();
    entry.shareMod = mod;
    const link = await mod.startHost(entry, {
      onStart: () => entry.driver?.onShareStart(mod),
      onStatus: (s) => entry.driver?.onShareStatus(s),
      onStop: () => entry.driver?.onShareStop(mod),
    });
    // Seed the shared board with the host's current artwork as the baseline
    // image stroke so late joiners replay it first.
    mod.broadcastStroke(entry, {
      strokeId: (await import("./strokes.ts")).newStrokeId(),
      tool: "image",
      color: "#ffffff",
      size: 1,
      dataURL: entry.driver?.snapshot(),
    });
    return link;
  }

  async function beginSharingPeer(entry: PaintEntry, descriptor: PeerDescriptor): Promise<void> {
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
    let entryRef: PaintEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "paint",
        title: "paint-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        minWidth: 360,
        minHeight: 260,
        width: 580,
        height: 440,
        isolated: true,
      },
      (chrome) =>
        buildPaintView(
          chrome,
          paintViewOpts(() => entryRef),
        ),
    );
    const view = value as PaintViewHandle;
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    entry.readOnly = true;
    (win as unknown as WinHandle)._instance = entry;
    entryRef = entry;
    entry.shareInfo = makeShareInfo({
      app: "paint",
      role: "peer",
      parentWin: entry.win,
      link: buildJoinUrl({
        scheme: "paint",
        secret: descriptor.secret,
        hostPubkey: descriptor.hostPubkey,
      }),
      onStop: () => entry.shareMod?.stopSharing(entry),
    });
    entry.ready = attachDriver(entry)
      .then(() => beginSharingPeer(entry, descriptor))
      .catch((e) => console.error("[paint] peer join failed:", e));
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    if (!(url instanceof URL)) return;
    const { parseJoinParams, roomIdForSecret } = await import("../../yorelink/invite.ts");
    const params = parseJoinParams(url);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: unknown) => {
      const w = win as WinHandle;
      const entry = w._instance;
      if (!entry || w.getAttribute("app") !== "paint") return;
      if (entry.share && entry.shareMod) entry.shareMod.stopSharing(entry);
      entry.driver?.flushSave();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
    });
    unbindPageHide = bindPageHide(() => {
      for (const win of livePaints()) (win as WinHandle)._instance?.driver?.flushSave();
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (getAllInstanceWindows("paint").length === 0) {
        const opened = await restoreDrafts(paintDocumentCfg as Parameters<typeof restoreDrafts>[0]);
        if (opened > 0) return;
      }
      target = await createDraft(paintDocumentCfg as Parameters<typeof createDraft>[0]);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[paint] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { type: "image", creator: "paint", body: "" });
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;
    let entryRef: PaintEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "paint",
        instanceKey: id,
        title: "paint:" + id,
        label: pathLabel(startPath),
        document: paintDocumentCfg,
        minimized: true,
        minWidth: 360,
        minHeight: 260,
        width: 580,
        height: 440,
        isolated: true,
      },
      (chrome) =>
        buildPaintView(
          chrome,
          paintViewOpts(() => entryRef),
        ),
    );
    const mountedWin = win as unknown as WinHandle;
    if (!mountedWin._instance) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      mountedWin._instance = entry;
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    showWindowGroup(mountedWin);
  }

  // Owner-window wiring (not peer windows): the document menu's Undo/Redo +
  // "Revert to ▸", and cross-source rename following.
  function wireOwnerWindow(entry: PaintEntry): void {
    entry.win._history = entry.history;
    entry.win._revert = {
      enabled: () => !entry.share && isWritablePath(entry.path!),
      flush: () => entry.driver?.flushSave(),
      apply: async () => {
        entry.driver?.pushUndo();
        await entry.driver?.loadInto();
      },
    };
    entry.unfollow = followById(entry.id as string, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.setTitle(pathLabel(newPath));
      },
      onGone: () => {
        entry.unfollow?.();
        hideWindowGroup(entry.win);
      },
    });
  }

  function hide(): void {
    for (const win of livePaints()) {
      if (isWinVisible(win)) {
        (win as WinHandle)._instance?.driver?.flushSave();
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return livePaints().some(isWinVisible);
  }

  function openFile(entry: { path?: string }): void {
    if (entry?.path) show(entry.path);
  }

  function onQuit(): void {
    for (const win of livePaints()) {
      const entry = (win as WinHandle)._instance;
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
