// Page — rich-text word processor on the sdk/gui toolkit. One window per open
// file, keyed by VFS inode (survives renames via followById). This file is the
// DOM-free lifecycle (the no-DOM gate): every yore-window handle is typed
// `unknown` (never introspected as a DOM element) and narrowed to a local
// structural `WinHandle` at each point of use, the same opaque-handle posture
// as text/paint document towards a DOM boundary — just spelled with a real
// type instead of `any`. The two format toolbars + statusbar chrome are
// toolkit widgets (view.ts); the contenteditable editor + all
// execCommand/Range/sanitize/print/link/fancytext/clipart/find/float logic live
// in the page-window.ts DOM driver behind an editor-host `.hostEl()`. Pure logic
// is in page-model.ts; find.js/float.js/export.js/share.js stay .js (they read
// the shared `entry`). Mirrors the document-editor spine (see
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
import { makeShareInfo } from "../../yorelink/share-dialogs.ts";
import { buildJoinUrl } from "../../yorelink/invite.ts";
import { buildPageView, type PageViewHandle, type PageViewOpts } from "./view.ts";
import { createPageDriver, bindPageHide, type PageEntry, type PageWin } from "./page-window.ts";
import { pathLabel } from "./page-model.ts";
import { clearDocumentContext } from "../../awareness-state.ts";

// Minimal, DOM-lib-independent view of the members this DOM-free lifecycle
// file touches on a yore-window element. `mountToolkitInstanceWindow`'s `win`
// is a real (but bare) `Element` — missing `.dataset`/`.setTitle`/
// `._instance`, which only exist on the `HTMLElement` augmentation in
// js/types/globals.d.ts — so every handle this file receives is treated as
// `unknown` and narrowed to this shape at the point of use, mirroring
// `_instance` already being `unknown` on that same ambient augmentation.
interface WinHandle {
  classList: { contains(name: string): boolean };
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  setTitle(label: string): void;
  _instance?: PageEntry;
}

// The lazily-imported collab module (./share.ts), typed off its own exports
// rather than duplicating yorelink/yorelink-doc.ts's unexported hook/status
// shapes — same `typeof import(...)` pattern as js/apps/egg's lazy modules.
type ShareModule = typeof import("./share.ts");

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

function livePages(): unknown[] {
  return getAllInstanceWindows("page");
}
function isWinVisible(win: unknown): boolean {
  const w = win as WinHandle;
  return !w.classList.contains("minimized") && !w.dataset.closed;
}

function newEntry(path: string | null, win: unknown, view: PageViewHandle): PageEntry {
  return {
    win: win as PageWin,
    view,
    driver: null,
    id: null,
    path,
    editor: null,
    root: null,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer: false,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    collabRead: () => "",
    collabWrite: () => {},
  };
}

function attachDriver(entry: PageEntry): Promise<void> {
  let editorHost: unknown = null;
  let colorHost: unknown = null;
  entry.view.withEditorHost((el) => {
    editorHost = el;
  });
  entry.view.withColorHost((el) => {
    colorHost = el;
  });
  entry.driver = createPageDriver(editorHost, colorHost, entry);
  return entry.driver.ready;
}

export function create() {
  const pageDocumentCfg = {
    type: "page",
    appLabel: "Page",
    fileIcon: "px-file-text",
    folderIcon: "px-pen-square",
    draftBody: { type: "page", creator: "page", body: "<p></p>" },
    open: (p: string) => show(p),
    exporter: {
      formats: ["pdf", "html", "md"],
      async build(win: unknown, format: string) {
        const entry = (win as WinHandle)._instance;
        if (!entry?.editor) return null;
        if (format === "pdf") {
          // pdfFromHost is export-pdf.ts's opaque-host door: this DOM-free
          // lifecycle hands the editor across as `unknown`, and the one
          // HTMLElement cast lives inside that fenced module (#627 Phase 5
          // stage 0, design doc Decision 7 "Page's PDF export").
          const { pdfFromHost } = await import("../../export-pdf.ts");
          return pdfFromHost(entry.editor, { background: "#ffffff" });
        }
        const { toHtmlDocument, toMarkdown } = await import("./export.ts");
        // Non-null the editor without naming a DOM type (this file compiles
        // under the no-DOM gate's es2022+webworker lib, where `HTMLElement`
        // does not exist) — the guard above already proved it present.
        const readyEntry = entry as PageEntry & { editor: NonNullable<PageEntry["editor"]> };
        if (format === "html") return toHtmlDocument(readyEntry);
        // toMarkdown's walker takes a structural DOM-node view (export.ts
        // stays DOM-lib-independent — it's also reached from this DOM-free
        // lifecycle); a real HTMLElement's .childNodes satisfies that walk
        // contract at runtime (every DOM node has nodeType/textContent/etc.)
        // but isn't structurally identical to it (e.g. plain DOM textContent
        // is nullable, Node lacks Element-only members) — bridge via unknown.
        return toMarkdown(readyEntry as unknown as Parameters<typeof toMarkdown>[0]);
      },
    },
    extraMenuItems: (win: unknown) => {
      const entry = (win as WinHandle)._instance;
      return [
        { separator: true },
        {
          label: entry?.shareMod?.isSharing(entry) ? "Stop YoreLink" : "YoreLink…",
          action: async () => {
            if (entry) await onShareClick(entry);
          },
        },
      ];
    },
  };

  // Collab module is lazy — the network stack stays offline until Share.
  let _share: ShareModule | null = null;
  async function shareModule(): Promise<ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  function pageViewOpts(getEntry: () => PageEntry | undefined): PageViewOpts {
    return {
      onCmd: (cmd) => getEntry()?.driver?.exec(cmd),
      onBlockStyle: (v) => getEntry()?.driver?.formatBlock(v),
      onFontFamily: (v) => getEntry()?.driver?.fontName(v),
      onFontSize: (v) => getEntry()?.driver?.fontSize(v),
      onLink: () => getEntry()?.driver?.openLink(),
      onFancyText: () => getEntry()?.driver?.insertFancyText(),
      onClipart: () => getEntry()?.driver?.insertClipart(),
      onFind: () => getEntry()?.driver?.openFind(false),
      onPrint: () => getEntry()?.driver?.print(),
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  async function onShareClick(entry: PageEntry): Promise<void> {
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
        app: "page",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => mod.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  function onShareStatus(entry: PageEntry, s: CollabStatus): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    // role is always "host"/"peer" at runtime (yorelink-doc.ts pins it from the
    // connection descriptor) — CollabStatus keeps it as `string` so this
    // handler stays assignable as doc-collab's onStatus hook (whose upstream
    // YoreLinkStatus.role is also untyped-narrower `string`).
    entry.view.setShareStatus({ role: role as "host" | "peer", state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName && entry.win) entry.win.setTitle(hostDocName);
    const editable = state === "connected";
    if (entry.editor) entry.editor.setAttribute("contenteditable", editable ? "true" : "false");
    entry.view.setBanner(
      state === "connected"
        ? null
        : state === "connecting"
          ? "Connecting to host…"
          : "Host disconnected — this session is read only.",
    );
  }

  function onShareStopped(entry: PageEntry): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.clearShareStatus();
    if (!entry.isPeer) entry.driver?.applyWritability();
  }

  // Mount a transient fileless window for a joining peer.
  async function mountPeerWindow(descriptor: PeerDescriptor): Promise<void> {
    bindLifecycleListeners();
    let entryRef: PageEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "page",
        title: "page-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 720,
        height: 540,
        isolated: true,
      },
      (chrome) =>
        buildPageView(
          chrome,
          pageViewOpts(() => entryRef),
        ),
    );
    const view = value as PageViewHandle;
    const entry = newEntry(null, win, view);
    entry.isPeer = true;
    (win as unknown as WinHandle)._instance = entry;
    entryRef = entry;
    await attachDriver(entry);
    (async () => {
      const mod = await shareModule();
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
            entry.win.dataset.closed = "1";
          } catch {
            /* ignore */
          }
          hideWindowGroup(entry.win);
        },
      });
    })().catch((e) => console.error("[page] peer join failed:", e));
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
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: unknown) => {
      const w = win as WinHandle;
      const entry = w._instance;
      if (!entry || w.getAttribute("app") !== "page") return;
      entry.driver?.flushSave();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
      clearDocumentContext("page");
    });
    unbindPageHide = bindPageHide(() => {
      for (const win of livePages()) (win as WinHandle)._instance?.driver?.flushSave();
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (livePages().length === 0) {
        const opened = await restoreDrafts(pageDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(pageDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[page] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { type: "page", creator: "page", body: "<p></p>" });
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;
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
      (chrome) =>
        buildPageView(
          chrome,
          pageViewOpts(() => entryRef),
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
    await mountedWin._instance?.driver?.ready;
    showWindowGroup(mountedWin);
    setTimeout(() => mountedWin._instance?.driver?.focus(), 80);
  }

  function wireOwnerWindow(entry: PageEntry): void {
    entry.win._history = entry.history;
    entry.win._revert = {
      enabled: () => !entry.shareMod?.isSharing(entry) && entry.writable !== false,
      flush: () => entry.driver?.flushSave(),
      apply: async () => {
        await entry.driver?.revert();
      },
    };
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
    for (const win of livePages()) {
      if (isWinVisible(win)) {
        (win as WinHandle)._instance?.driver?.flushSave();
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return livePages().some(isWinVisible);
  }

  function openFile(entry: { path?: string }): void {
    if (entry?.path) show(entry.path);
  }

  function onQuit(): void {
    clearDocumentContext("page");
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
    unbindPageHide?.();
    unbindPageHide = null;
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
