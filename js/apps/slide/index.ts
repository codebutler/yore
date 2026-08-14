// Slide — HyperCard-style stack editor on the sdk/gui toolkit. One window per
// open stack, keyed by VFS inode (survives renames via followById). This file
// is the DOM-free lifecycle (the no-DOM gate): every yore-window handle is the
// opaque `SlideWin` handle (slide-window.ts), the same posture as text/paint/
// page. The toolbar/paint-toolbar/statusbar chrome is toolkit widgets
// (view.ts); the card stage + author/paint/play machinery lives in the
// slide-window.ts DOM driver behind one `.hostEl()` host. Pure data is
// model.js; pure helpers slide-model.ts; render.js/rich.js/link.js/
// transition.js/script.js/share.js/present.js stay .js (they read the
// shared `entry`). Mirrors the document-editor spine (see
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
import { serializeStack } from "./model.ts";
import { buildSlideView, type SlideViewHandle, type SlideViewOpts } from "./view.ts";
import {
  createSlideDriver,
  bindPageHide,
  type SlideEntry,
  type SlideWin,
  type SlideShareModule,
} from "./slide-window.ts";
import type { Host } from "../../../sdk/platform/dom.ts";
import { pathLabel } from "./slide-model.ts";
import type { SlideShareEntry } from "./share.ts";

// share.ts is dynamically imported at runtime (shareModule(), below) so the
// network/collab stack stays out of Slide's cold-boot path — this is a
// type-only import (fully erased) purely to name its exported shape.
type ShareModule = typeof import("./share.ts");

// The full status payload from share.ts's hooks.onStatus, forwarded
// verbatim to the statusbar chip + share-info dialog (never destructure-
// and-rebuild — see .claude/rules/yorelink.md); mirrors yorelink-doc.ts's own
// (unexported) YoreLinkStatus shape. Only `role`/`hostDocName` are read
// directly here, to retitle a peer window to the host's document name.
interface SlideShareStatus {
  state: string;
  memberCount: number;
  role: string;
  hostName: string;
  hostDocName: string;
  participants: Array<{ name: string; role: string; isSelf: boolean }>;
}

// A join-link descriptor for a peer window (roomId derived from the
// secret, hostPubkey from the invite link — see openUrl/mountPeerWindow).
interface PeerDescriptor {
  roomId: string;
  secret: string;
  hostPubkey: string;
}

// share.ts's SlideShareEntry is a deliberately looser CRDT-boundary view of
// SlideEntry (stack cards/backgrounds narrowed to {id} plain-JSON units —
// see share.ts's own header comment); SlideEntry satisfies it at runtime
// (stack is always populated by the time collab starts) but not by static
// nullability, so cross into it with one cast at this seam rather than
// loosening either type's real shape.
function asShareEntry(entry: SlideEntry): SlideShareEntry {
  return entry as unknown as SlideShareEntry;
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

function liveSlides(): SlideWin[] {
  return getAllInstanceWindows("slide") as SlideWin[];
}
function isWinVisible(win: SlideWin): boolean {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

interface SlideDraftBody {
  type: string;
  creator: string;
  body: string;
}

function draftBody(): SlideDraftBody {
  return {
    type: "slide",
    creator: "slide",
    body: serializeStack({
      version: 2,
      width: 640,
      height: 400,
      current: 0,
      backgrounds: [{ id: "bg-init0001", paint: "", objects: [] }],
      cards: [
        { id: "card-init0001", bgId: "bg-init0001", transition: "none", paint: "", objects: [] },
      ],
    }),
  };
}

function newEntry(path: string | null, win: SlideWin, view: SlideViewHandle): SlideEntry {
  return {
    win,
    view,
    driver: null,
    id: null,
    path,
    stack: null,
    saveTimer: null,
    editLayer: "card",
    isPeer: false,
    history: null,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    root: null,
    goto: () => {},
    playState: null,
  };
}

// Build the driver over the view's stage host + run its ready (load + history).
function attachDriver(entry: SlideEntry): Promise<void> {
  let hostEl: Host | null = null;
  entry.view.withStageHost((el) => {
    hostEl = el;
  });
  if (!hostEl) throw new Error("Slide stage host was not provided");
  entry.driver = createSlideDriver(hostEl, entry);
  return entry.driver.ready;
}

export function create() {
  const slideDocumentCfg = {
    type: "slide",
    appLabel: "Slide",
    fileIcon: "px-card",
    folderIcon: "px-card",
    draftBody,
    open: (p: string) => show(p),
    exporter: {
      formats: ["pdf"],
      build: (win: SlideWin) => win._instance?.driver?.exportPdf() ?? null,
    },
    extraMenuItems: (win: SlideWin) => {
      const entry = win._instance;
      return [
        { type: "separator" },
        {
          label: entry?.shareMod?.isSharing(entry) ? "Stop YoreLink" : "YoreLink…",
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

  // The view's callbacks resolve the entry lazily off a holder (the driver
  // doesn't exist when the view is built), then dispatch to the driver.
  function slideViewOpts(getEntry: () => SlideEntry | undefined): SlideViewOpts {
    return {
      onToolPick: (t) => getEntry()?.driver?.setTool(t),
      onClipart: () => getEntry()?.driver?.insertClipart(),
      onBgToggle: () => getEntry()?.driver?.toggleLayer(),
      onNewCard: () => getEntry()?.driver?.newCard(),
      onNewBg: () => getEntry()?.driver?.newBackground(),
      onDupCard: () => getEntry()?.driver?.duplicateCard(),
      onDeleteCard: () => getEntry()?.driver?.deleteCard(),
      onPlay: () => getEntry()?.driver?.startPlay(),
      onPresent: () => getEntry()?.driver?.startPresentation(),
      onPlayStop: () => getEntry()?.playState?.stop(),
      onPrev: () => getEntry()?.driver?.prev(),
      onNext: () => getEntry()?.driver?.next(),
      onCardLabelClick: (e) => getEntry()?.driver?.openJumpMenu({ left: e.left, bottom: e.bottom }),
      onPaintToolPick: (t) => getEntry()?.driver?.setPaintTool(t),
      onPaintSize: (s) => getEntry()?.driver?.setPaintSize(s),
      onShareStatusClick: () => getEntry()?.shareInfo?.toggle(),
    };
  }

  // ── Collab ────────────────────────────────────────────────────────────────
  async function onShareClick(entry: SlideEntry): Promise<void> {
    const mod = await shareModule();
    entry.shareMod = mod as unknown as SlideShareModule;
    if (mod.isSharing(asShareEntry(entry))) {
      await mod.stopSharing(asShareEntry(entry));
      return;
    }
    const link = await mod.startHost(asShareEntry(entry), {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "slide",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => mod.stopSharing(asShareEntry(entry)),
      });
      entry.shareInfo.open();
    }
  }

  // Forward the WHOLE status payload to the chip + info dialog — never
  // destructure-and-rebuild (drops hostDocName/participants).
  function onShareStatus(entry: SlideEntry, s: SlideShareStatus): void {
    entry.view.setShareStatus(s as Parameters<SlideViewHandle["setShareStatus"]>[0]);
    entry.shareInfo?.update(s);
    if (s.role !== "peer") return;
    if (s.hostDocName) entry.win.setTitle(s.hostDocName);
  }

  function onShareStopped(entry: SlideEntry): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.clearShareStatus();
  }

  // Peer flow: join an existing stack in a fresh transient window (no file, no
  // document cfg). `descriptor` is { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor: PeerDescriptor): Promise<void> {
    bindLifecycleListeners();
    let entryRef: SlideEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "slide",
        title: "slide-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 720,
        height: 540,
        isolated: true,
      },
      (chrome) =>
        buildSlideView(
          chrome,
          slideViewOpts(() => entryRef),
        ),
    );
    const view = value as SlideViewHandle;
    const mountedWin = win as unknown as SlideWin;
    const entry = newEntry(null, mountedWin, view);
    entry.isPeer = true;
    mountedWin._instance = entry;
    entryRef = entry;
    entry.ready = attachDriver(entry)
      .then(async () => {
        const mod = await shareModule();
        entry.shareMod = mod as unknown as SlideShareModule;
        entry.shareInfo = makeShareInfo({
          app: "slide",
          role: "peer",
          parentWin: entry.win,
          link: buildJoinUrl({
            scheme: "slide",
            secret: descriptor.secret,
            hostPubkey: descriptor.hostPubkey,
          }),
          onStop: () => mod.stopSharing(asShareEntry(entry)),
        });
        await mod.startPeer(asShareEntry(entry), descriptor, {
          onStatus: (s) => onShareStatus(entry, s),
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
      })
      .catch((e) => console.error("[slide] peer join failed:", e));
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    const u = url instanceof URL ? url : null;
    if (!u) {
      show();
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

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win: SlideWin) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "slide") return;
      entry.driver?.flushSave();
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
    });
    unbindPageHide = bindPageHide(() => {
      for (const win of liveSlides()) win._instance?.driver?.flushSave();
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (liveSlides().length === 0) {
        const opened = await restoreDrafts(
          slideDocumentCfg as unknown as Parameters<typeof restoreDrafts>[0],
        );
        if (opened > 0) return;
      }
      target = await createDraft(slideDocumentCfg as unknown as Parameters<typeof createDraft>[0]);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[slide] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, draftBody());
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;
    let entryRef: SlideEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "slide",
        instanceKey: id,
        title: "slide:" + id,
        label: pathLabel(startPath),
        document: slideDocumentCfg,
        minimized: true,
        width: 720,
        height: 540,
        isolated: true,
      },
      (chrome) =>
        buildSlideView(
          chrome,
          slideViewOpts(() => entryRef),
        ),
    );
    const mountedWin = win as unknown as SlideWin;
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
  function wireOwnerWindow(entry: SlideEntry): void {
    entry.win._history = entry.history;
    entry.win._revert = {
      enabled: () => !entry.shareMod?.isSharing(entry) && isWritablePath(entry.path!),
      flush: () => entry.driver?.flushSave(),
      apply: async () => {
        const { readById } = await import("../../vfs/index.ts");
        const { parseStack } = await import("./model.ts");
        const rec = await readById(entry.id!).catch(() => null);
        entry.stack = parseStack(rec?.body || "");
        entry.driver?.gotoCard(entry.stack.current);
        entry.history?.sync();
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
    for (const win of liveSlides()) {
      if (isWinVisible(win)) {
        win._instance?.driver?.flushSave();
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveSlides().some(isWinVisible);
  }

  function openFile(entry: { path?: string } | null | undefined): void {
    if (entry?.path) show(entry.path);
  }

  function onQuit(): void {
    try {
      _share?.stopActive();
    } catch {
      /* ignore */
    }
    for (const win of liveSlides()) {
      const entry = win._instance;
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

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost stack ──────
  // Return type guarantees `_instance` is present (unlike SlideWin's optional
  // field) — every live/visible Slide window has already run attachDriver by
  // the time a scripting verb can reach it.
  function frontStack(): SlideWin & { _instance: SlideEntry } {
    const wins = liveSlides().filter(isWinVisible);
    const win = wins.find((w) => w.classList.contains("active")) || wins[wins.length - 1];
    if (!win) {
      const err = new Error("no Slide stack window is open") as Error & { code?: string };
      err.code = "APP_NOT_RUNNING";
      throw err;
    }
    return win as SlideWin & { _instance: SlideEntry };
  }

  function next(): void {
    const win = frontStack();
    win._instance.driver!.gotoCard(win._instance.stack!.current + 1);
  }
  function previous(): void {
    const win = frontStack();
    win._instance.driver!.gotoCard(win._instance.stack!.current - 1);
  }
  function first(): void {
    frontStack()._instance.driver!.gotoCard(0);
  }
  function last(): void {
    const win = frontStack();
    win._instance.driver!.gotoCard(win._instance.stack!.cards.length - 1);
  }
  function goTo({ card }: { card: number }): void {
    frontStack()._instance.driver!.gotoCard(card - 1);
  }
  function count(): number {
    return frontStack()._instance.stack!.cards.length;
  }
  function current(): number {
    return frontStack()._instance.stack!.current + 1;
  }

  return {
    show,
    hide,
    isVisible,
    openFile,
    openUrl,
    onQuit,
    next,
    previous,
    first,
    last,
    goTo,
    count,
    current,
  };
}
