// Burst — vector + bitmap graphics studio (Fireworks-inspired), on the sdk/gui
// toolkit. One window per open `burst` file, keyed by VFS inode (survives
// renames via followById). This file is the DOM-free lifecycle (the no-DOM
// gate): every raw yore-window handle is treated through `BurstWinHandle`, a
// structural (non-DOM) interface listing just the properties this file
// touches — never a real DOM type, same posture as text/paint/slide. The
// tool toolbox / symbol banner / statusbar chrome (view.ts) and the
// Properties/Layers rail (panels.ts) are both toolkit widgets; the SVG
// canvas, all pointer interaction, the floating text editor, and symbol-edit
// mode live in the burst-window.ts DOM driver behind two `.hostEl()` hosts.
// Pure data + geometry is model.js; serialize.js/boolean.js/share.js stay
// .js — render.ts/export.ts are DOM-typed drivers (issue #554 PR-B3e).
// Mirrors the document-editor spine (see .claude/rules/gui-apps.md §
// "Porting a file-backed document editor").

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
import { buildBurstView, type BurstViewHandle, type BurstViewOpts } from "./view.ts";
import {
  createBurstDriver,
  bindPageHide,
  type BurstEntry,
  type BurstWin,
  type BurstShareModule,
} from "./burst-window.ts";
import type { BurstShareStatus, BurstShareEntry } from "./share.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

// The lazily-loaded share.ts module's exported surface — typed off the real
// module (erased at compile time; does NOT force an eager import, so Burst
// stays offline until the user clicks Collab).
type BurstShareModuleExports = typeof import("./share.ts");

// burst-window.ts's `BurstShareModule`/`BurstEntry` and share.ts's own
// module-namespace/`BurstShareEntry` are each narrower, independently-typed
// views of the same runtime objects (one per owning module's needs) — cast
// at this seam, same posture as panels.ts's asModelArg family.
function asShareEntry(entry: BurstEntry): BurstShareEntry {
  return entry as unknown as BurstShareEntry;
}
function asShareModule(mod: BurstShareModuleExports): BurstShareModule {
  return mod as unknown as BurstShareModule;
}

// Structural view of a yore-window handle for the bookkeeping this DOM-free
// lifecycle does directly (open/visible checks, close-event filtering,
// reading/stashing the per-window instance) — the DOM-free counterpart of
// burst-window.ts's own `BurstWin` (which the driver casts into once an
// entry exists). Real (DOM-typed) window handles satisfy this structurally
// at runtime; `newEntry` casts through `unknown` into `BurstWin` at the
// point a raw handle becomes a BurstEntry.win.
interface BurstWinHandle {
  classList: { contains(name: string): boolean };
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  _instance?: BurstEntry;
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

function liveBursts(): BurstWinHandle[] {
  return getAllInstanceWindows("burst") as unknown as BurstWinHandle[];
}
function isWinVisible(win: BurstWinHandle): boolean {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

function pathLabel(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || "Burst";
}

function newEntry(path: string | null, win: BurstWinHandle, view: BurstViewHandle): BurstEntry {
  return {
    win: win as unknown as BurstWin,
    view,
    driver: null,
    root: null,
    path,
    id: null,
    // Populated by the driver's loadDoc before any use (type-only cast).
    doc: null as unknown as import("./burst-window.ts").BurstDoc,
    canvas: null,
    overlay: null,
    stage: null,
    panels: null,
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

// Build the driver over the view's two host boxes (stage + rail) + run its
// ready (load + panels + history).
function attachDriver(entry: BurstEntry): Promise<void> {
  let stageEl: Host | null = null;
  let railEl: Host | null = null;
  entry.view.withStageHost((el) => {
    stageEl = el;
  });
  entry.view.withRailHost((el) => {
    railEl = el;
  });
  if (!stageEl || !railEl) throw new Error("Burst hosts were not provided");
  entry.driver = createBurstDriver({ stage: stageEl, rail: railEl }, entry);
  return entry.driver.ready;
}

export function create() {
  const burstDocumentCfg = {
    type: "burst",
    appLabel: "Burst",
    fileIcon: "px-shapes",
    folderIcon: "px-zap",
    draftBody: { type: "burst", creator: "burst", body: "" },
    open: (p: string) => show(p),
    exporter: {
      formats: ["png", "svg"],
      async build(win: BurstWinHandle, format: string) {
        const doc = win._instance?.driver?.getDoc();
        if (!doc) return null;
        const { toPNG, toSVGString } = await import("./export.ts");
        return format === "png" ? toPNG(doc, 2) : toSVGString(doc);
      },
    },
    extraMenuItems: (win: BurstWinHandle) => {
      const entry = win._instance;
      return [
        { type: "separator" },
        {
          label: entry?.share ? "Stop YoreLink" : "YoreLink…",
          action: () => entry && onShareClick(entry),
        },
      ];
    },
  };

  // The sharing module is lazy — the network stack stays offline until Collab.
  let _share: BurstShareModuleExports | null = null;
  async function shareModule(): Promise<BurstShareModuleExports> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  // The view's callbacks resolve the entry lazily off a holder (the driver
  // doesn't exist yet when the view is built), then dispatch to the driver.
  function burstViewOpts(getEntry: () => BurstEntry | undefined): BurstViewOpts {
    return {
      onToolPick: (t) => getEntry()?.driver?.pickTool(t),
      onSnapToggle: () => getEntry()?.driver?.toggleSnap(),
      onPlace: () => getEntry()?.driver?.placeImage(),
      onExitSymbol: () => getEntry()?.driver?.exitSymbolEdit(),
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  // ── Collab ────────────────────────────────────────────────────────────────
  async function onShareClick(entry: BurstEntry): Promise<void> {
    if (entry.share) {
      (await shareModule()).stopSharing(asShareEntry(entry));
      return;
    }
    const mod = await shareModule();
    entry.shareMod = asShareModule(mod);
    const link = await mod.startHost(asShareEntry(entry), {
      onStatus: (s: BurstShareStatus) => onShareStatus(entry, s),
      onStop: () => onShareStop(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "burst",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => entry.shareMod?.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  // Forward the WHOLE status payload to the chip + info dialog — never
  // destructure-and-rebuild (drops hostDocName/participants).
  function onShareStatus(entry: BurstEntry, s: BurstShareStatus): void {
    entry.view.setShareStatus(s);
    entry.shareInfo?.update(s);
    if (s.role !== "peer") return;
    // Peer windows have no file — title them with the host's document name.
    if (s.hostDocName) entry.win.setTitle(s.hostDocName);
  }

  function onShareStop(entry: BurstEntry): void {
    entry.shareMod = null;
    entry.view.clearShareStatus();
    try {
      entry.shareInfo?.close();
    } catch {
      /* ignore */
    }
    entry.shareInfo = null;
    if (entry.isPeer) {
      try {
        entry.win.dataset.closed = "1";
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
        title: "burst-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        minWidth: 420,
        minHeight: 300,
        width: 760,
        height: 560,
        isolated: true,
      },
      (chrome) =>
        buildBurstView(
          chrome,
          burstViewOpts(() => entryRef),
        ),
    );
    const view = value as BurstViewHandle;
    const winHandle = win as unknown as BurstWinHandle;
    const entry = newEntry(null, winHandle, view);
    entry.isPeer = true;
    entry.readOnly = true;
    winHandle._instance = entry;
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
          onStop: () => entry.shareMod?.stopSharing(entry),
        });
        await mod.startPeer(asShareEntry(entry), descriptor, {
          onStatus: (s: BurstShareStatus) => onShareStatus(entry, s),
          onStop: () => onShareStop(entry),
          onDoc: (docStr: string) => entry.driver?.applyRemoteDoc(docStr),
        });
      })
      .catch((e) => console.error("[burst] peer join failed:", e));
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

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: BurstWinHandle) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "burst") return;
      if (entry.share && entry.shareMod) entry.shareMod.stopSharing(entry);
      entry.driver?.flushSave();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
    });
    unbindPageHide = bindPageHide(() => {
      for (const win of liveBursts()) win._instance?.driver?.flushSave();
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (liveBursts().length === 0) {
        const opened = await restoreDrafts(burstDocumentCfg as Parameters<typeof restoreDrafts>[0]);
        if (opened > 0) return;
      }
      target = await createDraft(burstDocumentCfg as Parameters<typeof createDraft>[0]);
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
    const id = entryStat.id!;
    const startPath = entryStat.path!;
    let entryRef: BurstEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "burst",
        instanceKey: id,
        title: "burst:" + id,
        label: pathLabel(startPath),
        document: burstDocumentCfg,
        minimized: true,
        minWidth: 420,
        minHeight: 300,
        width: 760,
        height: 560,
        isolated: true,
      },
      (chrome) =>
        buildBurstView(
          chrome,
          burstViewOpts(() => entryRef),
        ),
    );
    const mountedWin = win as unknown as BurstWinHandle;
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
  // "Revert to ▸", and cross-source rename following. (win._history also gets
  // reassigned by the driver on symbol enter/exit — a scratch undo stack.)
  function wireOwnerWindow(entry: BurstEntry): void {
    entry.win._history = entry.driver?.getHistory();
    entry.win._revert = {
      enabled: () => !entry.share && isWritablePath(entry.path!),
      flush: () => entry.driver?.flushSave(),
      apply: () => entry.driver?.revertApply(),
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
    for (const win of liveBursts()) {
      if (isWinVisible(win)) {
        win._instance?.driver?.flushSave();
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveBursts().some(isWinVisible);
  }

  function openFile(entry: { path?: string } | null | undefined): void {
    if (entry?.path) show(entry.path);
  }

  function onQuit(): void {
    for (const win of liveBursts()) {
      const entry = win._instance;
      if (entry?.share && entry.shareMod) {
        try {
          entry.shareMod.stopSharing(entry);
        } catch {
          /* ignore */
        }
      }
      if (entry?.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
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
