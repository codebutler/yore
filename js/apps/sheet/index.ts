// Sheet — spreadsheet on the sdk/gui toolkit. One window per open file, keyed by
// VFS inode (survives renames via followById). This file is the DOM-free
// lifecycle (the no-DOM gate): every yore-window handle is typed `unknown`
// (never introspected as a DOM element) and narrowed to the shared `SheetWin`
// shape at each point of use, the same opaque-handle posture as
// text/page/paint towards a DOM boundary — just spelled with a real type
// instead of `any`. The format toolbar + formula bar + statusbar window are
// toolkit widgets (view.ts + Sheet); all cell/selection/edit/fill/resize/formula
// policy lives in sheet-window.ts. Pure logic is in sheet-model.ts; image
// mapping and picker policy is in sheet-images.ts; share.ts is a per-cell CRDT binding over
// js/yorelink/yorelink-doc.ts. Mirrors the document-editor spine (see
// .claude/rules/gui-apps.md § "Porting a file-backed document editor").

import {
  stat as vfsStat,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.ts";
import { followById } from "../../follow-by-id.ts";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.ts";
import { on as busOn } from "../../bus.ts";
import { getAllInstanceWindows } from "../../app-mount.ts";
import { mountToolkitInstanceWindow, mountToolkitWindow } from "../../gui-app.ts";
import { onPageHide } from "../../../sdk/platform/dom.ts";
import { windowHandle } from "../../../sdk/platform/window.ts";
import { getWindowInstance, setWindowInstance } from "../../window-manager/window-instance.ts";
import { setWindowHistory, setWindowRevert } from "../../window-manager/window-policy-state.ts";
import { makeShareInfo } from "../../yorelink/share-dialogs.ts";
import { buildJoinUrl } from "../../yorelink/invite.ts";
import { buildSheetView, type SheetViewHandle, type SheetViewOpts } from "./view.ts";
import {
  createSheetDriver,
  sheetWindowInstanceKey,
  type SheetEntry,
  type SheetWin,
} from "./sheet-window.ts";
import { pathLabel, emptyBody, emptyBodyJson, toCsv } from "./sheet-model.ts";
import type * as ShareModule from "./share.ts";

// The yore-window handle this DOM-free lifecycle drives is sheet-window.ts's
// `SheetWin` (itself the shared `DocWin` shape plus Sheet's own members) — no
// second local declaration of the same window; document policy is held in the
// shared handle-keyed policy store (the epic's silent-failure trap).
type WinHandle = SheetWin;

// The subset of yorelink-doc.ts's (unexported) YoreLinkStatus this file reads
// off a share-status callback.
interface CollabStatus {
  role: string;
  state: string;
  memberCount: number;
  hostName: string;
  hostDocName: string;
}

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

function liveSheets(): unknown[] {
  return getAllInstanceWindows("sheet");
}
function isWinVisible(win: unknown): boolean {
  const w = win as WinHandle;
  return !w.flag("minimized") && !w.flag("closed");
}

function newEntry(path: string | null, win: unknown, view: SheetViewHandle): SheetEntry {
  return {
    win: win as SheetWin,
    view,
    driver: null,
    id: null,
    path,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer: false,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    state: emptyBody(),
    active: { col: 1, row: 1 },
    selection: null,
    selectedImageId: null,
    scheduleSave: () => {},
    recordHistory: () => {},
    applyCollab: () => {},
  };
}

function attachDriver(entry: SheetEntry): Promise<void> {
  entry.driver = createSheetDriver(entry.view.sheet, entry.view.formula, entry);
  return entry.driver.ready;
}

export function create() {
  const sheetDocumentCfg = {
    type: "sheet",
    appLabel: "Sheet",
    fileIcon: "px-grid-2x2",
    folderIcon: "px-grid-2x2",
    draftBody: () => ({ type: "sheet", creator: "sheet", body: emptyBodyJson() }),
    open: (p: string) => show(p),
    exporter: {
      formats: ["pdf", "csv"],
      async build(win: unknown, format: string) {
        const entry = getWindowInstance(windowHandle(win), sheetWindowInstanceKey);
        if (!entry?.driver) return null;
        if (format === "csv") return toCsv(entry.state);
        const { pdfFromSheet } = await import("../../export-pdf.ts");
        return pdfFromSheet(entry.state, { background: "#ffffff" });
      },
    },
    extraMenuItems: (win: unknown) => {
      const entry = getWindowInstance(windowHandle(win), sheetWindowInstanceKey);
      return [
        { type: "separator" },
        {
          label: entry?.shareMod?.isSharing(entry) ? "Stop YoreLink" : "YoreLink…",
          action: () => entry && onShareClick(entry),
        },
      ];
    },
  };

  // Collab module is lazy — the network stack stays offline until Share.
  let _share: typeof ShareModule | null = null;
  async function shareModule(): Promise<typeof ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  function sheetViewOpts(getEntry: () => SheetEntry | undefined): SheetViewOpts {
    return {
      onCmd: (cmd) => getEntry()?.driver?.applyStyle(cmd),
      onFmt: (fmt) => getEntry()?.driver?.applyFmt(fmt),
      onClipart: () => getEntry()?.driver?.insertClipart(),
      onFancyText: () => getEntry()?.driver?.insertFancyText(),
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  async function onShareClick(entry: SheetEntry): Promise<void> {
    const mod = await shareModule();
    entry.shareMod = mod;
    if (mod.isSharing(entry)) {
      await mod.stopSharing(entry);
      return;
    }
    const link = await mod.startHost(entry, {
      onStatus: (s: CollabStatus) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "sheet",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => mod.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  function onShareStatus(entry: SheetEntry, s: CollabStatus): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    // role is always "host"/"peer" at runtime (yorelink-doc.ts pins it from the
    // connection descriptor) — CollabStatus keeps it as `string` so this
    // handler stays assignable as doc-collab's onStatus hook (whose upstream
    // YoreLinkStatus.role is also untyped-narrower `string`).
    entry.view.setShareStatus({ role: role as "host" | "peer", state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName && entry.win) entry.win.setTitle(String(hostDocName));
    const editable = state === "connected";
    entry.driver?.setPeerEditable(editable);
    entry.view.setBanner(
      state === "connected"
        ? null
        : state === "connecting"
          ? "Connecting to host…"
          : "Host disconnected — this session is read only.",
    );
  }

  function onShareStopped(entry: SheetEntry): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.clearShareStatus();
    if (!entry.isPeer) entry.driver?.applyWritability();
  }

  // Mount a transient fileless window for a joining peer.
  async function mountPeerWindow(descriptor: PeerDescriptor): Promise<void> {
    bindLifecycleListeners();
    let entryRef: SheetEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "sheet",
        title: "sheet-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 720,
        height: 460,
        isolated: true,
      },
      (window) =>
        buildSheetView(
          window,
          sheetViewOpts(() => entryRef),
        ),
    );
    const view = value as SheetViewHandle;
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    setWindowInstance(windowHandle(win), sheetWindowInstanceKey, entry);
    entryRef = entry;
    await attachDriver(entry);
    (async () => {
      const mod = await shareModule();
      entry.shareMod = mod;
      entry.shareInfo = makeShareInfo({
        app: "sheet",
        role: "peer",
        parentWin: entry.win,
        link: buildJoinUrl({
          scheme: "sheet",
          secret: descriptor.secret,
          hostPubkey: descriptor.hostPubkey,
        }),
        onStop: () => mod.stopSharing(entry),
      });
      await mod.startPeer(entry, descriptor, {
        onStatus: (s: CollabStatus) => onShareStatus(entry, s),
        onStop: () => {
          try {
            entry.shareInfo?.close();
          } catch {
            /* ignore */
          }
          entry.shareInfo = null;
          try {
            entry.win.setFlags({ closed: true });
          } catch {
            /* ignore */
          }
          hideWindowGroup(entry.win);
        },
      });
    })().catch((e) => console.error("[sheet] peer join failed:", e));
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    const u = url instanceof URL ? url : null;
    if (!u) {
      if (typeof url === "string") show();
      return;
    }
    const { parseJoinParams, roomIdForSecret } = await import("../../yorelink/invite.ts");
    const params = parseJoinParams(u);
    if (!params) {
      show();
      return;
    }
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindSheetHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: unknown) => {
      const w = win as WinHandle;
      const entry = getWindowInstance(windowHandle(w), sheetWindowInstanceKey);
      if (!entry || w.app() !== "sheet") return;
      entry.driver?.flushSave();
      entry.driver?.dispose();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
    });
    unbindSheetHide = onPageHide(() => {
      for (const win of liveSheets())
        getWindowInstance(windowHandle(win), sheetWindowInstanceKey)?.driver?.flushSave();
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (liveSheets().length === 0) {
        // document-window.ts's inferred param types don't (yet) express the
        // draftBody-as-function / extraMenuItems item shapes sheetDocumentCfg
        // actually uses at runtime — cast rather than widen a shared,
        // out-of-scope file.
        const opened = await restoreDrafts(
          sheetDocumentCfg as unknown as Parameters<typeof restoreDrafts>[0],
        );
        if (opened > 0) return;
      }
      target = await createDraft(sheetDocumentCfg as unknown as Parameters<typeof createDraft>[0]);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[sheet] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, {
        type: "sheet",
        creator: "sheet",
        body: emptyBodyJson(),
      });
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;
    let entryRef: SheetEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "sheet",
        instanceKey: id,
        title: "sheet:" + id,
        label: pathLabel(startPath),
        document: sheetDocumentCfg,
        minimized: true,
        width: 720,
        height: 460,
        isolated: true,
      },
      (window) =>
        buildSheetView(
          window,
          sheetViewOpts(() => entryRef),
        ),
    );
    const mountedWin = win as unknown as WinHandle;
    if (!getWindowInstance(windowHandle(mountedWin), sheetWindowInstanceKey)) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      setWindowInstance(windowHandle(mountedWin), sheetWindowInstanceKey, entry);
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    await getWindowInstance(windowHandle(mountedWin), sheetWindowInstanceKey)?.driver?.ready;
    showWindowGroup(mountedWin);
    setTimeout(
      () => getWindowInstance(windowHandle(mountedWin), sheetWindowInstanceKey)?.driver?.focus(),
      80,
    );
  }

  function wireOwnerWindow(entry: SheetEntry): void {
    setWindowHistory(entry.win, entry.history);
    setWindowRevert(entry.win, {
      enabled: () => !entry.shareMod?.isSharing(entry) && entry.writable !== false,
      flush: async () => {
        await entry.driver?.flushSave();
      },
      apply: async () => {
        await entry.driver?.revert();
      },
    });
    entry.unfollow = followById(entry.id as string, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.setTitle(pathLabel(newPath));
        entry.driver?.applyWritability();
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    });
  }

  function hide(): void {
    for (const win of liveSheets()) {
      if (isWinVisible(win)) {
        getWindowInstance(windowHandle(win), sheetWindowInstanceKey)?.driver?.flushSave();
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveSheets().some(isWinVisible);
  }

  function openFile(entry: { path?: string }): void {
    if (entry?.path) show(entry.path);
  }

  function onQuit(): void {
    try {
      _share?.stopActive();
    } catch {
      /* ignore */
    }
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    unbindSheetHide?.();
    unbindSheetHide = null;
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
