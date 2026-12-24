// Sheet — spreadsheet on the sdk/gui toolkit. One window per open file, keyed by
// VFS inode (survives renames via followById). This file is the DOM-free
// lifecycle (the no-DOM gate): every yore-window uses the shared `SheetWin`
// semantic policy handle. The format toolbar + formula bar + statusbar window are
// toolkit widgets (view.ts + Sheet); all cell/selection/edit/fill/resize/formula
// policy lives in sheet-window.ts. Pure logic is in sheet-model.ts; image
// mapping and picker policy is in sheet-images.ts; share.ts is a per-cell CRDT binding over
// sdk/net/yorelink/internal/yorelink-doc.ts. Mirrors the document-editor spine (see
// .claude/rules/gui-apps.md § "Porting a file-backed document editor").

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
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import { getWindowInstance, setWindowInstance } from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
import { peerReadOnlyBanner } from "../../sdk/net/yorelink/collab.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { buildSheetView, type SheetViewHandle, type SheetViewOpts } from "./view.ts";
import {
  createSheetDriver,
  sheetWindowInstanceKey,
  type SheetEntry,
  type SheetWin,
} from "./sheet-window.ts";
import { pathLabel, emptyBody, emptyBodyJson, toCsv } from "./sheet-model.ts";
import type * as ShareModule from "./share.ts";
import { type DocumentCfg } from "../../sdk/system/documents.ts";
import { saveForQuit } from "../../sdk/system/documents/model.ts";

// The yore-window handle this DOM-free lifecycle drives is sheet-window.ts's
// `SheetWin` (itself the shared `DocWin` shape plus Sheet's own members) — no
// second local declaration of the same window; document policy is held in the
// shared handle-keyed policy store (the epic's silent-failure trap).
// The subset of yorelink-doc.ts's (unexported) YoreLinkStatus this file reads
// off a share-status callback.
interface CollabStatus {
  role: string;
  state: string;
  memberCount: number;
  hostName: string;
  hostDocName: string;
  hostProblem: string;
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

function liveSheets(): SheetWin[] {
  return getAllInstanceWindows("sheet");
}
function isWinVisible(win: SheetWin): boolean {
  return !win.isMinimized() && !win.isClosed();
}

function newEntry(
  path: string | null | undefined,
  win: SheetWin,
  view: SheetViewHandle,
): SheetEntry {
  return {
    win,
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
    structureChanged: null,
  };
}

function attachDriver(entry: SheetEntry): Promise<void> {
  entry.driver = createSheetDriver(entry.view.sheet, entry.view.formula, entry);
  return entry.driver.ready;
}

function observeSheetFailure(completion: Promise<unknown>, label: string): void {
  void completion.then(undefined, async (error: unknown) => {
    try {
      await console.error(label, error);
    } catch {
      // Diagnostic failure cannot create another detached rejection.
    }
  });
}

function flushEntry(entry: SheetEntry): void {
  const owner = mountedEnvironmentOf(entry.win);
  const saving = entry.driver?.flushSave();
  if (!saving) return;
  if (owner) owner.retirement.own(saving);
  else observeSheetFailure(saving, "[sheet] detached save failed:");
}

function stopEntrySharing(entry: SheetEntry): void {
  const owner = mountedEnvironmentOf(entry.win);
  const stopping = entry.shareMod?.stopSharing(entry);
  if (!stopping) return;
  if (owner) owner.retirement.own(stopping);
  else observeSheetFailure(stopping, "[sheet] leaving session failed:");
}

export function create() {
  const sheetDocumentCfg: DocumentCfg = {
    app: "sheet",
    type: "sheet",
    appLabel: "Sheet",
    fileIcon: "px-data-table",
    folderIcon: "px-data-table",
    draftBody: () => ({ type: "sheet", creator: "sheet", body: emptyBodyJson() }),
    open: (p: string) => show(p),
    save: (win) => getWindowInstance(win, sheetWindowInstanceKey)?.driver?.flushSave(),
    isSharing: (win) => {
      const entry = getWindowInstance(win, sheetWindowInstanceKey);
      return !!entry?.shareMod?.isSharing(entry);
    },
    stopSharing: (win) => {
      const entry = getWindowInstance(win, sheetWindowInstanceKey);
      return entry?.shareMod?.isSharing(entry) ? entry.shareMod.stopSharing(entry) : undefined;
    },
    exporter: {
      formats: ["pdf", "csv"],
      async build(win, format: string) {
        const entry = getWindowInstance(win, sheetWindowInstanceKey);
        if (!entry?.driver) return null;
        if (format === "csv") return toCsv(entry.state);
        const { pdfFromSheet } = await import("../../sdk/lib/pdf.ts");
        return pdfFromSheet(entry.state);
      },
    },
  };

  // Collab module is lazy — the network stack stays offline until Share.
  let _share: typeof ShareModule | null = null;
  async function shareModule(): Promise<typeof ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  function sheetViewOpts(
    getEntry: () => SheetEntry | undefined,
    { canShare }: { canShare: boolean },
  ): SheetViewOpts {
    return {
      onCmd: (cmd) => getEntry()?.driver?.applyStyle(cmd),
      onFmt: (fmt) => getEntry()?.driver?.applyFmt(fmt),
      // Back to the grid afterwards, so Ctrl/⌘+Z undoes the edit just made.
      onStructure: (axis, kind) => {
        const driver = getEntry()?.driver;
        driver?.editStructure(axis, kind);
        driver?.focus();
      },
      onClipart: () => getEntry()?.driver?.insertClipart(),
      onFancyText: () => getEntry()?.driver?.insertFancyText(),
      onShare: () => {
        const entry = getEntry();
        if (entry) return onShareClick(entry);
        return;
      },
      canShare,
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
      onStatus: (s: CollabStatus) => {
        onShareStatus(entry, s);
      },
      onStop: () => {
        onShareStopped(entry);
      },
    });
    entry.view.setSharing(mod.isSharing(entry));
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "sheet",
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

  function onShareStatus(entry: SheetEntry, s: CollabStatus): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    if (entry.shareMod) entry.view.setSharing(entry.shareMod.isSharing(entry));
    // role is always "host"/"peer" at runtime (yorelink-doc.ts pins it from the
    // connection descriptor) — CollabStatus keeps it as `string` so this
    // handler stays assignable as doc-collab's onStatus hook (whose upstream
    // YoreLinkStatus.role is also untyped-narrower `string`).
    entry.view.setShareStatus({ role: role as "host" | "peer", state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) entry.win.title(hostDocName);
    const editable = state === "connected";
    entry.driver?.setPeerEditable(editable);
    entry.view.setBanner(peerReadOnlyBanner(state, s.hostProblem));
  }

  function onShareStopped(entry: SheetEntry): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.setSharing(false);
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
        title: "sheet-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 720,
        height: 460,
        isolated: true,
      },
      (window) =>
        buildSheetView(
          window,
          sheetViewOpts(() => entryRef, { canShare: false }),
        ).handle,
    );
    const view = value as SheetViewHandle;
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    setWindowInstance(win, sheetWindowInstanceKey, entry);
    entryRef = entry;
    await attachDriver(entry);
    observeSheetFailure(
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
          onStop: () => {
            stopEntrySharing(entry);
          },
        });
        await mod.startPeer(entry, descriptor, {
          onStatus: (s: CollabStatus) => {
            onShareStatus(entry, s);
          },
          onStop: () => {
            try {
              entry.shareInfo?.close();
            } catch {
              /* ignore */
            }
            entry.shareInfo = null;
            try {
              entry.win.visible(false);
            } catch {
              /* ignore */
            }
            hideWindowGroup(entry.win);
          },
        });
      })(),
      "[sheet] peer join failed:",
    );
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    let u: URL | null = url instanceof URL ? url : null;
    if (!u && typeof url === "string") {
      try {
        u = new URL(url);
      } catch {
        u = null;
      }
    }
    if (!u) {
      if (typeof url === "string") await show();
      return;
    }
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = await acceptInvite(u, "Sheet");
    if (invite === "declined") return;
    if (!invite) {
      await show();
      return;
    }
    await mountPeerWindow(invite);
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindSheetHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("sheet", (w) => {
      const entry = getWindowInstance(w, sheetWindowInstanceKey);
      if (!entry) return;
      flushEntry(entry);
      entry.driver?.dispose();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.shareMod?.isSharing(entry)) stopEntrySharing(entry);
    });
    unbindSheetHide = onPageHide(() => {
      for (const win of liveSheets()) {
        const entry = getWindowInstance(win, sheetWindowInstanceKey);
        if (entry) flushEntry(entry);
      }
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../sdk/system/documents.ts");
      if (liveSheets().length === 0) {
        // document-window.ts's inferred param types don't (yet) express the
        // draftBody-as-function item shape sheetDocumentCfg
        // actually uses at runtime — cast rather than widen a shared,
        // out-of-scope file.
        const opened = await restoreDrafts(sheetDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(sheetDocumentCfg);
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
    const { win, value: view } = await mountToolkitInstanceWindow<SheetViewHandle>(
      {
        app: "sheet",
        instanceKey: id,
        title: "sheet:" + String(id),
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
          sheetViewOpts(() => entryRef, { canShare: true }),
        ).handle,
    );
    const mountedWin = win;
    if (!getWindowInstance(mountedWin, sheetWindowInstanceKey)) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      setWindowInstance(mountedWin, sheetWindowInstanceKey, entry);
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    await getWindowInstance(mountedWin, sheetWindowInstanceKey)?.driver?.ready;
    showWindowGroup(mountedWin);
    setTimeout(() => getWindowInstance(mountedWin, sheetWindowInstanceKey)?.driver?.focus(), 80);
  }

  function wireOwnerWindow(entry: SheetEntry): void {
    setWindowHistory(entry.win, entry.history);
    setWindowRevert(entry.win, {
      enabled: () => !entry.shareMod?.isSharing(entry) && entry.writable,
      flush: async () => {
        await entry.driver?.flushSave();
      },
      apply: async (options) => {
        await entry.driver?.revert(options);
      },
    });
    entry.unfollow = followById(browserVfs, entry.id as string, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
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
        const entry = getWindowInstance(win, sheetWindowInstanceKey);
        if (entry) flushEntry(entry);
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveSheets().some(isWinVisible);
  }

  // Returns show()'s promise so the dev loop's hot rebuild (app-registry's
  // replaceAppModuleForDevelopment) can wait for the window to be fully
  // re-opened — file read, editor filled, records wired — before it acts.
  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    const saving = saveForQuit(liveSheets(), sheetDocumentCfg);
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    unbindSheetHide?.();
    unbindSheetHide = null;
    try {
      await saving;
    } finally {
      await _share?.stopActive();
    }
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}

import * as browserVfs from "../../sdk/system/files.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
