import type { PageFile } from "./driver.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
// Page — rich-text word processor on the sdk/gui toolkit. One window per open
// file, keyed by VFS inode (survives renames via followById). This file is the
// DOM-free lifecycle (the no-DOM gate): every yore-window is represented by
// the typed semantic policy handle shared by the document apps. The two format
// toolbars + statusbar window are
// toolkit widgets (view.ts); the editing surface is
// `sdk/platform/renderer/dom/rich-text.ts`'s `RichTextSurface`, wired by driver.ts —
// which, since #627 Phase 5 stage 2, is DOM-FREE like this file (the old
// page-window.ts DOM driver is gone, and with it Page's last ledger entries).
// Pure logic is in page-model.ts; find.ts/float.ts/export.ts/share.ts read the
// shared `entry`. Mirrors the document-editor spine (see
// .claude/rules/gui-apps.md § "Porting a file-backed document editor").

import { YoreError } from "../../sdk/std/errors.ts";
import {
  stat as vfsStat,
  readById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
  folder,
} from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { showWindowGroup, hideWindowGroup, destroyWindowGroup } from "../../sdk/system/windows.ts";
import { getAllInstanceWindows, getInstanceWindow } from "../../sdk/system/windows/mount.ts";
import {
  mountToolkitInstanceWindow,
  mountToolkitWindow,
  onAppWindowClose,
} from "../../sdk/system/windows/toolkit-app.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
import { peerReadOnlyBanner, type YoreLinkEnd } from "../../sdk/net/yorelink/collab.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { buildPageView, type PageViewHandle, type PageViewOpts } from "./view.ts";
import {
  createPageDriver,
  documentPolicy,
  pageWindowInstanceKey,
  type PageEntry,
  type PageWin,
} from "./driver.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import { getWindowInstance, setWindowInstance } from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import { pathLabel } from "./page-model.ts";
import { importedBody } from "./document-storage.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { notify } from "../../sdk/system/notify.ts";
import { clearDocumentContext } from "../../sdk/system/awareness.ts";
import type { DocumentCfg } from "../../sdk/system/documents.ts";
import { saveForQuit } from "../../sdk/system/documents/model.ts";
import type * as ShareModule from "./share.ts";
import { isTooLarge, TOO_LARGE } from "./share-size.ts";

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

function livePages(): PageWin[] {
  return getAllInstanceWindows("page");
}
function isWinVisible(win: PageWin): boolean {
  return !win.isMinimized() && !win.isClosed();
}

function notReady(): never {
  throw new Error("Page editor is not ready");
}

function newEntry(path: string | null | undefined, win: PageWin, view: PageViewHandle): PageEntry {
  return {
    win,
    view,
    driver: null,
    id: null,
    path,
    surface: null,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer: false,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    collabRead: () => "",
    collabCheckpointDocument: () => promiseFrom(notReady),
    collabReceive: () => promiseFrom(notReady),
    collabAdmit: notReady,
    collabWritten: notReady,
    collabHistory: notReady,
  };
}

function attachDriver(entry: PageEntry, initial?: PageFile): Promise<void> {
  entry.driver = createPageDriver(entry, initial);
  return entry.driver.ready;
}

function reportSaveFailure(error: unknown): void {
  console.error("[page] save failed:", error);
}

export function create() {
  const retirement = new AsyncRetirement();
  let retired = false;
  const isRetired = () => retired;
  function trackPageWork<T>(completion: Promise<T>): Promise<T> {
    retirement.own(completion);
    return completion;
  }
  // Hooks such as share-info Stop and window-close notifications do not await
  // returned work. Capture their window owner before the operation can dispose it.
  function launchPageWork(win: PageWin, run: () => unknown): void {
    const owner = mountedEnvironmentOf(win);
    const completion = run();
    if (!(completion instanceof Promise)) return;
    const pending: Promise<unknown> = completion;
    retirement.own(pending);
    if (owner) owner.retirement.own(pending);
    else {
      // This observes the original failure; diagnostic failures cannot create a
      // second detached rejection when there is no mounted owner.
      void pending.then(undefined, async (error: unknown) => {
        try {
          await console.error("[page] detached action failed:", error);
        } catch {
          /* diagnostic sink */
        }
      });
    }
  }

  const pageDocumentCfg: DocumentCfg = {
    app: "page",
    type: "page",
    appLabel: "Page",
    fileIcon: "px-file-text",
    folderIcon: "px-pen-square",
    draftBody: { type: "page", creator: "page", body: "<p></p>" },
    open: (p: string) => show(p),
    save: (win) => getWindowInstance(win, pageWindowInstanceKey)?.driver?.flushSave(),
    isSharing: (win) => {
      const entry = getWindowInstance(win, pageWindowInstanceKey);
      return !!entry?.shareMod?.isSharing(entry);
    },
    stopSharing: (win) => {
      const entry = getWindowInstance(win, pageWindowInstanceKey);
      return entry?.shareMod?.isSharing(entry) ? entry.shareMod.stopSharing(entry) : undefined;
    },
    exporter: {
      formats: ["pdf", "html", "md"],
      // Page has no export that is a Page document: the web page is the
      // closest, and the save-failure notice says what it lacks.
      recovery: {
        format: "html",
        full: false,
        loses: "its theme colours become fixed colours and it is a web page, not a Page document",
      },
      async build(win, format: string) {
        const entry = getWindowInstance(win, pageWindowInstanceKey);
        const surface = entry?.surface;
        if (!surface) return null;
        if (format === "pdf") {
          const bytes = await surface.exportPdf();
          return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
        }
        if (format === "html") {
          const { toHtmlDocument } = await import("./export.ts");
          return toHtmlDocument(entry.path, await surface.checkpointStandaloneHtml());
        }
        const { richTextToMarkdown } = await import("../../sdk/gui/rich-text-export.ts");
        return richTextToMarkdown(await surface.checkpointTree());
      },
    },
  };

  // Collab module is lazy — the network stack stays offline until Share.
  let _share: typeof ShareModule | null = null;
  async function shareModule(): Promise<typeof ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  function pageViewOpts(
    getEntry: () => PageEntry | undefined,
    { canShare }: { canShare: boolean },
  ): PageViewOpts {
    return {
      onCmd: (cmd) => getEntry()?.driver?.exec(cmd),
      onBlockStyle: (v) => getEntry()?.driver?.formatBlock(v),
      onFontFamily: (v) => getEntry()?.driver?.fontName(v),
      onFontSize: (v) => getEntry()?.driver?.fontSize(v),
      onLink: () => getEntry()?.driver?.openLink(),
      onFancyText: () => getEntry()?.driver?.insertFancyText(),
      onClipart: () => getEntry()?.driver?.insertClipart(),
      onFind: () => getEntry()?.driver?.openFind(false),
      onReplace: () => getEntry()?.driver?.openFind(true),
      onPrint: () => getEntry()?.driver?.print(),
      onShare: () => {
        const entry = getEntry();
        if (entry) return trackPageWork(onShareClick(entry));
        return;
      },
      canShare,
      onColor: (v) => getEntry()?.driver?.setColor(v),
      onColorOpen: () => getEntry()?.driver?.beginColor(),
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  async function onShareClick(entry: PageEntry): Promise<void> {
    const mod = await shareModule();
    if (isRetired() || entry.win.isClosed()) return;
    entry.shareMod = mod;
    if (mod.isSharing(entry)) {
      await mod.stopSharing(entry);
      return;
    }
    let link: string | null;
    try {
      link = await mod.startHost(entry, {
        onStatus: (s: CollabStatus) => {
          onShareStatus(entry, s);
        },
        onStop: (why) => {
          onShareStopped(entry, why);
        },
        onFaultElsewhere: sayFaultElsewhere,
      });
    } catch (error) {
      if (!isTooLarge(error) || isRetired() || entry.win.isClosed()) throw error;
      await alertDialog(TOO_LARGE, { title: "YoreLink", parent: entry.win });
      return;
    }
    if (isRetired() || entry.win.isClosed()) {
      await mod.stopSharing(entry);
      return;
    }
    entry.view.setSharing(mod.isSharing(entry));
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "page",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => {
          launchPageWork(entry.win, () => mod.stopSharing(entry));
        },
      });
      await entry.shareInfo.open();
      if (isRetired() || entry.win.isClosed()) entry.shareInfo.close();
    }
  }

  function onShareStatus(entry: PageEntry, s: CollabStatus): void {
    if (isRetired() || entry.win.isClosed()) return;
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
    entry.view.setEditable(editable);
    entry.view.setBanner(peerReadOnlyBanner(state, s.hostProblem));
  }

  function sayFaultElsewhere(): void {
    notify("Sharing stopped on another computer after an error.", { title: "Page" });
  }

  function onShareStopped(entry: PageEntry, why: YoreLinkEnd): void {
    launchPageWork(entry.win, () => entry.shareInfo?.close());
    entry.shareInfo = null;
    entry.view.setSharing(false);
    entry.view.clearShareStatus();
    entry.driver?.applyWritability();
    if (entry.win.isClosed()) return;
    if (why === "fault")
      notify("Sharing stopped after an error. Your text is safe. Share it again to continue.", {
        title: "Page",
      });
    if (why === "too-large") notify(TOO_LARGE, { title: "Page" });
    if (why === "offline") notify("You are offline. Sharing stopped.", { title: "Page" });
  }

  /** A guest's session is over, and its window goes with it. After a fault the
   *  window says so first: closing it may end the app, message and all. */
  function onGuestStopped(entry: PageEntry, why: YoreLinkEnd): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    const close = () => {
      if (entry.win.isClosed()) return;
      entry.win.visible(false);
      hideWindowGroup(entry.win);
    };
    if ((why !== "fault" && why !== "too-large") || entry.win.isClosed()) {
      close();
      return;
    }
    entry.view.clearShareStatus();
    entry.view.setEditable(false);
    alertDialog(
      why === "too-large" ? TOO_LARGE : "Page could not show a change from another computer.",
      { title: "YoreLink Stopped", parent: entry.win },
    )
      .catch((error: unknown) => console.error("[page] dialog failed:", error))
      .finally(close);
  }

  // Mount a transient fileless window for a joining peer.
  async function mountPeerWindow(descriptor: PeerDescriptor): Promise<void> {
    bindLifecycleListeners();
    let entryRef: PageEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "page",
        title: "page-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 720,
        height: 540,
        isolated: true,
      },
      (window) =>
        buildPageView(
          window,
          pageViewOpts(() => entryRef, { canShare: false }),
        ).handle,
    );
    const view = value;
    if (!view) throw new TypeError("Page peer view was not constructed");
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    setWindowInstance(win, pageWindowInstanceKey, entry);
    entryRef = entry;
    await attachDriver(entry);
    if (isRetired() || win.isClosed()) return;
    setWindowHistory(win, entry.history);
    const peerJoining = (async () => {
      const mod = await shareModule();
      if (isRetired() || entry.win.isClosed()) return;
      entry.shareMod = mod;
      entry.shareInfo = makeShareInfo({
        app: "page",
        role: "peer",
        parentWin: entry.win,
        link: buildJoinUrl({
          scheme: "page",
          secret: descriptor.secret,
          hostPubkey: descriptor.hostPubkey,
        }),
        onStop: () => {
          launchPageWork(entry.win, () => mod.stopSharing(entry));
        },
      });
      await mod.startPeer(entry, descriptor, {
        onStatus: (s: CollabStatus) => {
          onShareStatus(entry, s);
        },
        onStop: (why) => {
          onGuestStopped(entry, why);
        },
        onFaultElsewhere: sayFaultElsewhere,
      });
      if (isRetired() || entry.win.isClosed()) await mod.stopSharing(entry);
    })().catch((e: unknown) => console.error("[page] peer join failed:", e));
    retirement.own(peerJoining);
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    const u = url instanceof URL ? url : null;
    if (!u) {
      if (typeof url === "string") await show();
      return;
    }
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = await acceptInvite(u, "Page");
    if (invite === "declined") return;
    if (!invite) {
      await show();
      return;
    }
    await mountPeerWindow(invite);
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("page", (w) => {
      const entry = getWindowInstance(w, pageWindowInstanceKey);
      if (!entry) return;
      entry.driver?.cancelPendingUi();
      entry.unfollow?.();
      if (entry.shareMod?.isSharing(entry))
        launchPageWork(entry.win, () => entry.shareMod?.stopSharing(entry));
      clearDocumentContext("page");
    });
    unbindPageHide = onPageHide(() => {
      for (const win of livePages())
        launchPageWork(win, () =>
          Promise.resolve(getWindowInstance(win, pageWindowInstanceKey)?.driver?.flushSave()).catch(
            reportSaveFailure,
          ),
        );
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../sdk/system/documents.ts");
      if (livePages().length === 0) {
        const opened = await restoreDrafts(pageDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(pageDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (!entryStat) {
      if (!isWritablePath(target)) {
        throw new YoreError(`File not found: ${target}`, "ENOENT");
      }
      await ensureParentFolders(target);
      entryStat = await vfsWrite(target, { type: "page", creator: "page", body: "<p></p>" });
    }
    const id = entryStat.id;
    const startPath = entryStat.path;
    const existing = getInstanceWindow("page", id);
    const existingEntry = existing ? getWindowInstance(existing, pageWindowInstanceKey) : undefined;
    if (existing && existingEntry) {
      await existingEntry.driver?.ready;
      showWindowGroup(existing);
      getWindowInstance(existing, pageWindowInstanceKey)?.driver?.focus();
      return;
    }
    // Acquire the source before publishing a window. Read failures must not
    // leave an empty editor registered under the file's identity.
    if (typeof id !== "string")
      throw new YoreError(`Page identity unavailable: ${startPath ?? target}`, "ENOENT");
    const record = await readById(id);
    if (typeof record.body !== "string")
      throw new YoreError(`Page content unavailable: ${String(startPath)}`, "ENOENT");
    const initial = record.body;
    const imported = importedBody({ ...record, body: initial }, documentPolicy);
    if (imported !== null) {
      const { createDraft } = await import("../../sdk/system/documents.ts");
      const draftBody = { type: "page", creator: "page", body: imported };
      const name = pathLabel(startPath).replace(/(.)\.[^.]*$/, "$1");
      await show(await createDraft({ ...pageDocumentCfg, draftBody }, name));
      return;
    }
    let entryRef: PageEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "page",
        instanceKey: id,
        title: "page:" + id,
        label: pathLabel(startPath),
        document: pageDocumentCfg,
        minimized: true,
        width: 720,
        height: 540,
        isolated: true,
      },
      (window) =>
        buildPageView(
          window,
          pageViewOpts(() => entryRef, { canShare: true }),
        ).handle,
    );
    const mountedWin = win;
    if (!getWindowInstance(mountedWin, pageWindowInstanceKey)) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      setWindowInstance(mountedWin, pageWindowInstanceKey, entry);
      entryRef = entry;
      try {
        await attachDriver(entry, { file: record, body: initial });
        wireOwnerWindow(entry);
      } catch (error) {
        try {
          destroyWindowGroup(mountedWin);
        } catch (cleanupError) {
          console.error("[page] failed-open cleanup:", cleanupError);
        }
        throw error;
      }
    }
    await getWindowInstance(mountedWin, pageWindowInstanceKey)?.driver?.ready;
    showWindowGroup(mountedWin);
    const focusTimer = setTimeout(
      () => getWindowInstance(mountedWin, pageWindowInstanceKey)?.driver?.focus(),
      80,
    );
    view.editor.own(() => {
      clearTimeout(focusTimer);
    });
  }

  function wireOwnerWindow(entry: PageEntry): void {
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
    for (const win of livePages()) {
      if (isWinVisible(win)) {
        launchPageWork(win, () =>
          Promise.resolve(getWindowInstance(win, pageWindowInstanceKey)?.driver?.flushSave()).catch(
            reportSaveFailure,
          ),
        );
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return livePages().some(isWinVisible);
  }

  // Returns show()'s promise so the dev loop's hot rebuild (app-registry's
  // replaceAppModuleForDevelopment) can wait for the window to be fully
  // re-opened — file read, editor filled, records wired — before it acts.
  function openFile(entry: { path?: string | null } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    retired = true;
    const saves = await Promise.allSettled([
      saveForQuit(livePages(), pageDocumentCfg),
      // A closed window's save may still be under way.
      ...livePages()
        .filter((win) => win.isClosed())
        .map((win) => getWindowInstance(win, pageWindowInstanceKey)?.driver?.flushSave()),
    ]);
    const failed = saves.find((result) => result.status === "rejected");
    const failures: unknown[] = [];
    if (failed?.status === "rejected") failures.push(failed.reason);
    try {
      clearDocumentContext("page");
    } catch (error) {
      failures.push(error);
    }
    let sharingRetired: Promise<void> | undefined;
    try {
      sharingRetired = _share?.stopActive();
    } catch {
      /* ignore */
    }
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    try {
      unbindPageHide?.();
    } catch (error) {
      failures.push(error);
    }
    unbindPageHide = null;
    const settled = await Promise.allSettled([
      retirement.settled(),
      Promise.resolve(sharingRetired),
    ]);
    for (const result of settled) if (result.status === "rejected") failures.push(result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Page shutdown failed");
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}

import * as browserVfs from "../../sdk/system/files.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
