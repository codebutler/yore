// Sheet — spreadsheet on the sdk/gui toolkit. One window per open file, keyed by
// VFS inode (survives renames via followById). This file is the DOM-free
// lifecycle (the no-DOM gate): every cb-window handle is an opaque `any`, the
// same posture as text/page/paint. The format toolbar + formula bar + statusbar
// chrome are toolkit widgets (view.ts); the `<table>` grid, the floating-image
// overlay, and all cell/selection/edit/fill/resize/formula logic live in the
// sheet-window.ts DOM driver behind a grid-host + formula-host `.hostEl()`. Pure
// logic is in sheet-model.ts; formula.js/overlay.js/share.js stay .js (they read
// the shared `entry`). Mirrors the document-editor spine (see
// .claude/rules/gui-apps.md § "Porting a file-backed document editor").

import {
  stat as vfsStat,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { getAllInstanceWindows } from "../../app-mount.js";
import { mountToolkitInstanceWindow, mountToolkitWindow } from "../../gui-app.ts";
import { makeShareInfo } from "../../collab/share-dialogs.ts";
import { buildJoinUrl } from "../../collab/invite.ts";
import { buildSheetView, type SheetViewHandle, type SheetViewOpts } from "./view.ts";
import { createSheetDriver, bindSheetHide, type SheetEntry } from "./sheet-window.ts";
import { pathLabel, emptyBody, emptyBodyJson, toCsv } from "./sheet-model.ts";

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

function liveSheets(): any[] {
  return getAllInstanceWindows("sheet");
}
function isWinVisible(win: any): boolean {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

function newEntry(path: string | null, win: any, view: SheetViewHandle): SheetEntry {
  return {
    win,
    view,
    driver: null,
    id: null,
    path,
    root: null,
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
    grid: null,
    scroller: null,
    overlay: null,
    formulaInput: null,
    editingTd: null,
    editingPrev: null,
    scheduleSave: () => {},
    recordHistory: () => {},
    applyCollab: () => {},
  };
}

function attachDriver(entry: SheetEntry): Promise<void> {
  let gridHost: unknown = null;
  let formulaHost: unknown = null;
  entry.view.withGridHost((el) => {
    gridHost = el;
  });
  entry.view.withFormulaHost((el) => {
    formulaHost = el;
  });
  entry.driver = createSheetDriver(gridHost, formulaHost, entry);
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
      async build(win: any, format: string) {
        const entry = win._instance as SheetEntry | undefined;
        if (!entry?.driver) return null;
        if (format === "csv") return toCsv(entry.state);
        const { pdfFromTallElement } = await import("../../export-pdf.ts");
        return pdfFromTallElement(entry.driver.buildExportTable(), { background: "#ffffff" });
      },
    },
    extraMenuItems: (win: any) => {
      const entry = win._instance as SheetEntry | undefined;
      return [
        { type: "separator" },
        {
          label: entry?.shareMod?.isSharing(entry) ? "Stop Collab" : "Collab…",
          action: () => entry && onShareClick(entry),
        },
      ];
    },
  };

  // Collab module is lazy — the network stack stays offline until Share.
  let _share: any = null;
  async function shareModule(): Promise<any> {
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
      onStatus: (s: any) => onShareStatus(entry, s),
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

  function onShareStatus(entry: SheetEntry, s: any): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.view.setShareStatus({ role, state, memberCount, hostName });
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
  async function mountPeerWindow(descriptor: any): Promise<void> {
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
      (chrome) =>
        buildSheetView(
          chrome,
          sheetViewOpts(() => entryRef),
        ),
    );
    const view = value as SheetViewHandle;
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    (win as any)._instance = entry;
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
        onStatus: (s: any) => onShareStatus(entry, s),
        onStop: () => {
          try {
            entry.shareInfo?.close();
          } catch {
            /* ignore */
          }
          entry.shareInfo = null;
          try {
            entry.win.dataset.closed = "1";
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
    const { parseJoinParams, roomIdForSecret } = await import("../../collab/invite.ts");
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
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: any) => {
      const entry = win._instance as SheetEntry | undefined;
      if (!entry || win.getAttribute("app") !== "sheet") return;
      entry.driver?.flushSave();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
    });
    unbindSheetHide = bindSheetHide(() => {
      for (const win of liveSheets()) win._instance?.driver?.flushSave();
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
    const id = entryStat.id;
    const startPath = entryStat.path;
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
      (chrome) =>
        buildSheetView(
          chrome,
          sheetViewOpts(() => entryRef),
        ),
    );
    const mountedWin: any = win;
    if (!mountedWin._instance) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      mountedWin._instance = entry;
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    await mountedWin._instance.driver?.ready;
    showWindowGroup(mountedWin);
    setTimeout(() => mountedWin._instance?.driver?.focus(), 80);
  }

  function wireOwnerWindow(entry: SheetEntry): void {
    entry.win._history = entry.history;
    entry.win._revert = {
      enabled: () => !entry.shareMod?.isSharing(entry) && entry.writable !== false,
      flush: () => entry.driver?.flushSave(),
      apply: async () => {
        await entry.driver?.revert();
      },
    };
    entry.unfollow = followById(entry.id as string, {
      onPath: (newPath: string) => {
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
        win._instance?.driver?.flushSave();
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
