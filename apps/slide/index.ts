// Slide — HyperCard-style stack editor on the sdk/gui toolkit. One window per
// open stack, keyed by VFS inode (survives renames via followById). This file
// is the DOM-free lifecycle (the no-DOM gate): every yore-window handle is the
// opaque `SlideWin` handle (slide-window.ts), the same posture as text/paint/
// page. The toolbar/paint-toolbar/statusbar window is toolkit widgets
// (view.ts); the card stage + author/paint/play/presentation machinery lives
// in the renderer behind the public Slide widget. Pure data is model.js;
// pure helpers slide-model.ts; link.ts/script.ts/share.ts stay app policy
// and consume only semantic Slide events. Mirrors the document-editor spine (see
// .claude/rules/gui-apps.md § "Porting a file-backed document editor").

import {
  stat as vfsStat,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
  folder,
} from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import {
  onAppWindowClose,
  mountToolkitInstanceWindow,
  mountToolkitWindow,
} from "../../sdk/system/windows/toolkit-app.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import { getWindowInstance, setWindowInstance } from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { serializeStack } from "./model.ts";
import { buildSlideView, type SlideViewHandle, type SlideViewOpts } from "./view.ts";
import {
  createSlideDriver,
  type SlideEntry,
  type SlideDriver,
  type SlideWin,
  type SlideShareModule,
  slideWindowInstanceKey,
} from "./slide-window.ts";
import { pathLabel } from "./slide-model.ts";
import {
  peerReadOnlyBanner,
  peerSessionEditable,
  type LinkParticipant,
} from "../../sdk/net/yorelink/collab.ts";
import type { SlideShareEntry } from "./share.ts";
import type * as ShareModule from "./share.ts";
import { type DocumentCfg } from "../../sdk/system/documents.ts";
import { saveForQuit } from "../../sdk/system/documents/model.ts";

// The full status payload from share.ts's hooks.onStatus, forwarded
// verbatim to the statusbar chip + share-info dialog (never destructure-
// and-rebuild — see .claude/rules/yorelink.md); mirrors yorelink-doc.ts's own
// (unexported) YoreLinkStatus shape. A peer reads `state` as well: authoring
// stays off until that state is `connected` (issue #1038).
interface SlideShareStatus {
  state: string;
  memberCount: number;
  role: string;
  hostName: string;
  hostDocName: string;
  hostProblem: string;
  participants: LinkParticipant[];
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

function liveSlides(): SlideWin[] {
  return getAllInstanceWindows("slide");
}
function isWinVisible(win: SlideWin): boolean {
  return !win.isMinimized() && !win.isClosed();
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
    goto: () => {},
    playState: null,
  };
}

// Build the driver over the view's stage host + run its ready (load + history).
function attachDriver(entry: SlideEntry): Promise<void> {
  entry.driver = createSlideDriver(entry.view.stageHost, entry);
  return entry.driver.ready;
}

export function create() {
  const retirement = new AsyncRetirement();
  let retiring = false;
  const closing = new WeakSet<SlideEntry>();
  const admittedStarts = new WeakSet<Promise<unknown>>();
  const stopReceipts = new WeakMap<SlideEntry, Promise<void>>();
  const ending = (entry: SlideEntry) => retiring || closing.has(entry) || entry.win.isClosed();
  function ownStartup(completion: Promise<unknown>): void {
    if (admittedStarts.has(completion)) return;
    admittedStarts.add(completion);
    retirement.own(completion);
  }
  function stopShare(
    entry: SlideEntry,
    mod: Pick<typeof ShareModule, "stopSharing">,
  ): Promise<void> {
    const cached = stopReceipts.get(entry);
    if (cached) return cached;
    const completion = mod.stopSharing(asShareEntry(entry));
    stopReceipts.set(entry, completion);
    return completion;
  }
  function shareFor(mod: typeof ShareModule): SlideShareModule {
    return {
      isSharing: (entry) => mod.isSharing(asShareEntry(entry)),
      // The driver retains each exact publication; disposeScripts joins it.
      pushLocal: (entry) => mod.pushLocal(asShareEntry(entry)),
      stopSharing: (entry) => stopShare(entry, mod),
    };
  }
  function ownSave(entry: SlideEntry | undefined): void {
    const saving = entry?.driver?.flushSave();
    if (saving) retirement.own(saving);
  }
  function ownScripts(entry: SlideEntry | undefined): void {
    const disposal = entry?.driver?.disposeScripts();
    if (disposal) retirement.own(disposal);
  }
  const slideDocumentCfg: DocumentCfg = {
    app: "slide",
    type: "slide",
    appLabel: "Slide",
    fileIcon: "px-card",
    folderIcon: "px-card",
    draftBody,
    open: (p: string) => show(p),
    save: (win) => {
      const driver = getWindowInstance(win, slideWindowInstanceKey)?.driver;
      driver?.endEditing();
      return driver?.flushSave();
    },
    stopSharing: (win) => {
      const entry = getWindowInstance(win, slideWindowInstanceKey);
      if (!entry?.shareMod?.isSharing(entry)) return;
      // The others get the edit that is still open, too.
      entry.driver?.endEditing();
      return entry.shareMod.stopSharing(entry);
    },
  };

  // Sharing module is lazy — the network stack stays offline until Share.
  let _share: typeof ShareModule | null = null;
  async function shareModule(): Promise<typeof ShareModule> {
    if (!_share) _share = await import("./share.ts");
    return _share;
  }

  // The view's callbacks resolve the entry lazily off a holder (the driver
  // doesn't exist when the view is built), then dispatch to the driver.
  function slideViewOpts(
    getEntry: () => SlideEntry | undefined,
    { canShare }: { canShare: boolean },
  ): SlideViewOpts {
    return {
      onToolPick: (t) => getEntry()?.driver?.setTool(t),
      onClipart: () => getEntry()?.driver?.insertClipart(),
      onBgToggle: () => getEntry()?.driver?.toggleLayer(),
      onNewCard: () => getEntry()?.driver?.newCard(),
      onNewBg: () => getEntry()?.driver?.newBackground(),
      onDuplicateCard: () => getEntry()?.driver?.duplicateCard(),
      onDeleteCard: () => getEntry()?.driver?.deleteCard(),
      onPrint: () => getEntry()?.driver?.print(),
      onShare: () => {
        const entry = getEntry();
        if (entry) return onShareClick(entry);
        return;
      },
      canShare,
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
  /** The YoreLink command's label follows the share, and so does Undo/Redo:
   *  the history is off while sharing, so its edit operations are read again. */
  function showSharing(entry: SlideEntry, on: boolean): void {
    entry.view.setSharing(on);
    entry.history?.refresh();
  }

  function onShareClick(entry: SlideEntry): Promise<void> {
    const completion = onShareClickBody(entry);
    ownStartup(completion);
    return completion;
  }

  async function onShareClickBody(entry: SlideEntry): Promise<void> {
    if (ending(entry)) return;
    const mod = await shareModule();
    if (ending(entry)) return;
    entry.shareMod = shareFor(mod);
    if (mod.isSharing(asShareEntry(entry))) {
      await stopShare(entry, mod);
      showSharing(entry, false);
      return;
    }
    stopReceipts.delete(entry);
    let link: string | null;
    try {
      link = await mod.startHost(asShareEntry(entry), {
        onStatus: (s) => {
          onShareStatus(entry, s);
        },
        onStop: () => {
          onShareStopped(entry);
        },
      });
    } catch (primary) {
      if (ending(entry)) {
        try {
          await stopShare(entry, mod);
        } catch (cleanup) {
          if (cleanup !== primary)
            throw new AggregateError([primary, cleanup], "Slide share startup and shutdown failed");
          throw cleanup;
        }
      }
      throw primary;
    }
    if (ending(entry)) {
      await stopShare(entry, mod);
      return;
    }
    showSharing(entry, mod.isSharing(asShareEntry(entry)));
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "slide",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => {
          retirement.own(stopShare(entry, mod));
        },
      });
      await entry.shareInfo.open();
    }
  }

  // Forward the WHOLE status payload to the chip + info dialog — never
  // destructure-and-rebuild (drops hostDocName/participants).
  function onShareStatus(entry: SlideEntry, s: SlideShareStatus): void {
    if (entry.shareMod) showSharing(entry, entry.shareMod.isSharing(entry));
    entry.view.setShareStatus(s as Parameters<SlideViewHandle["setShareStatus"]>[0]);
    entry.shareInfo?.update(s);
    if (s.role !== "peer") return;
    if (s.hostDocName) entry.win.title(s.hostDocName);
    // Hosts stay editable for the whole session. A peer authors only while a
    // verified host is connected; connecting and disconnected are read-only.
    entry.driver?.setAuthorEditable(peerSessionEditable(s.state));
    entry.view.setBanner(peerReadOnlyBanner(s.state, s.hostProblem));
  }

  function onShareStopped(entry: SlideEntry): void {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    showSharing(entry, false);
    entry.view.clearShareStatus();
    entry.view.setBanner(null);
    if (!entry.isPeer) entry.driver?.setAuthorEditable(true);
  }

  // Peer flow: join an existing stack in a fresh transient window (no file, no
  // document cfg). `descriptor` is { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor: PeerDescriptor): Promise<void> {
    bindLifecycleListeners();
    let entryRef: SlideEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "slide",
        title: "slide-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 800, // 640 card + its 20px Artboard margin + the tool palette
        height: 540,
        isolated: true,
      },
      (window) =>
        buildSlideView(
          window,
          slideViewOpts(() => entryRef, { canShare: false }),
        ).handle,
    );
    const view = value;
    const mountedWin = win;
    if (!view) throw new TypeError("Slide peer view was not constructed");
    const entry = newEntry(null, mountedWin, view);
    entry.isPeer = true;
    // Read-only before the first status. The driver keeps the surface locked
    // until onShareStatus sees `connected`.
    entry.view.setBanner(peerReadOnlyBanner("connecting"));
    entry.view.setAuthoringEnabled(false);
    setWindowInstance(mountedWin, slideWindowInstanceKey, entry);
    entryRef = entry;
    entry.ready = attachDriver(entry)
      .then(async () => {
        if (ending(entry)) return;
        const mod = await shareModule();
        if (ending(entry)) return;
        stopReceipts.delete(entry);
        entry.shareMod = shareFor(mod);
        entry.shareInfo = makeShareInfo({
          app: "slide",
          role: "peer",
          parentWin: entry.win,
          link: buildJoinUrl({
            scheme: "slide",
            secret: descriptor.secret,
            hostPubkey: descriptor.hostPubkey,
          }),
          onStop: () => {
            retirement.own(stopShare(entry, mod));
          },
        });
        let failed = false;
        let primary: unknown;
        try {
          await mod.startPeer(asShareEntry(entry), descriptor, {
            onStatus: (s) => {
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
        } catch (error) {
          failed = true;
          primary = error;
        }
        if (ending(entry)) {
          try {
            await stopShare(entry, mod);
          } catch (cleanup) {
            if (failed && cleanup !== primary)
              throw new AggregateError(
                [primary, cleanup],
                "Slide peer startup and shutdown failed",
              );
            throw cleanup;
          }
        }
        if (failed) throw primary;
      })
      .catch((e: unknown) => console.error("[slide] peer join failed:", e));
    ownStartup(entry.ready);
    showWindowGroup(win);
  }

  async function openUrl(url: unknown): Promise<void> {
    const u = url instanceof URL ? url : null;
    if (!u) {
      await show();
      return;
    }
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = await acceptInvite(u, "Slide");
    if (invite === "declined") return;
    if (!invite) {
      await show();
      return;
    }
    await mountPeerWindow(invite);
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("slide", (win) => {
      const entry = getWindowInstance(win, slideWindowInstanceKey);
      if (!entry) return;
      closing.add(entry);
      ownScripts(entry);
      ownSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.shareMod?.isSharing(entry)) retirement.own(entry.shareMod.stopSharing(entry));
    });
    unbindPageHide = onPageHide(() => {
      for (const win of liveSlides()) ownSave(getWindowInstance(win, slideWindowInstanceKey));
    });
  }

  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../sdk/system/documents.ts");
      if (liveSlides().length === 0) {
        const opened = await restoreDrafts(slideDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(slideDocumentCfg);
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
    const id = entryStat.id;
    const startPath = entryStat.path;
    if (typeof id !== "string" || typeof startPath !== "string")
      throw new Error("Slide file has no persistent identity or path");
    let entryRef: SlideEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "slide",
        instanceKey: id,
        title: "slide:" + id,
        label: pathLabel(startPath),
        document: slideDocumentCfg,
        minimized: true,
        width: 800, // 640 card + its 20px Artboard margin + the tool palette
        height: 540,
        isolated: true,
      },
      (window) =>
        buildSlideView(
          window,
          slideViewOpts(() => entryRef, { canShare: true }),
        ).handle,
    );
    const mountedWin = win;
    if (!getWindowInstance(mountedWin, slideWindowInstanceKey)) {
      const entry = newEntry(startPath, mountedWin, view);
      entry.id = id;
      setWindowInstance(mountedWin, slideWindowInstanceKey, entry);
      entryRef = entry;
      await attachDriver(entry);
      wireOwnerWindow(entry);
    }
    showWindowGroup(mountedWin);
  }

  // Owner-window wiring (not peer windows): the document menu's Undo/Redo +
  // "Revert to ▸", and cross-source rename following.
  function hasOwnerDocument(entry: SlideEntry): entry is SlideEntry & { id: string; path: string } {
    return typeof entry.id === "string" && typeof entry.path === "string";
  }

  function wireOwnerWindow(entry: SlideEntry): void {
    if (!hasOwnerDocument(entry))
      throw new Error("Slide owner window requires a persisted document");
    setWindowHistory(entry.win, entry.history);
    setWindowRevert(entry.win, {
      enabled: () => !entry.shareMod?.isSharing(entry) && isWritablePath(entry.path),
      flush: async () => {
        await entry.driver?.flushSave();
      },
      apply: async () => {
        const { readById } = await import("../../sdk/system/files.ts");
        const { parseStack } = await import("./model.ts");
        entry.driver?.abandonTextEdit();
        const rec = await readById(entry.id).catch(() => null);
        entry.stack = parseStack(rec?.body || "");
        entry.driver?.loaded(rec);
        entry.driver?.gotoCard(entry.stack.current);
        entry.history?.sync();
      },
    });
    entry.unfollow = followById(browserVfs, entry.id, {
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
    for (const win of liveSlides()) {
      if (isWinVisible(win)) {
        ownSave(getWindowInstance(win, slideWindowInstanceKey));
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveSlides().some(isWinVisible);
  }

  // Returns show()'s promise so the dev loop's hot rebuild (app-registry's
  // replaceAppModuleForDevelopment) can wait for the window to be fully
  // re-opened — file read, editor filled, records wired — before it acts.
  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    retiring = true;
    const windows = liveSlides();
    for (const win of windows) {
      const startup = getWindowInstance(win, slideWindowInstanceKey)?.ready;
      if (startup) ownStartup(startup);
    }
    let failed = false;
    let primary: unknown;
    try {
      const lastSaves = async () => {
        try {
          await saveForQuit(windows, slideDocumentCfg);
        } finally {
          await _share?.stopActive();
        }
      };
      retirement.own(lastSaves());
      for (const win of windows) ownScripts(getWindowInstance(win, slideWindowInstanceKey));
      try {
        beforeCloseUnsub?.();
      } catch {
        /* ignore */
      }
      beforeCloseUnsub = null;
      unbindPageHide?.();
      unbindPageHide = null;
    } catch (error) {
      failed = true;
      primary = error;
    }
    try {
      await retirement.settled();
    } catch (cleanup) {
      if (failed && cleanup !== primary)
        throw new AggregateError(
          [primary, cleanup],
          "Slide shutdown and resource retirement failed",
        );
      throw cleanup;
    }
    if (failed) throw primary;
  }

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost stack ──────
  // Every live/visible Slide window has already run attachDriver by the time a
  // scripting verb can reach it.
  function frontStack(): { driver: SlideDriver; stack: SlideStack } {
    const wins = liveSlides().filter(isWinVisible);
    const win = wins.find((w) => w.isActive()) || itemAt(wins, wins.length - 1);
    if (!win) {
      throw new YoreError("No Slide stack window is open", "APP_NOT_RUNNING");
    }
    const entry = getWindowInstance(win, slideWindowInstanceKey);
    if (!entry) throw new YoreError("Slide stack has no application state", "APP_NOT_RUNNING");
    const { driver, stack } = entry;
    if (!driver || !stack) throw new YoreError("Slide stack is not ready", "APP_NOT_RUNNING");
    return { driver, stack };
  }

  function next(): void {
    const entry = frontStack();
    entry.driver.gotoCard(entry.stack.current + 1);
  }
  function previous(): void {
    const entry = frontStack();
    entry.driver.gotoCard(entry.stack.current - 1);
  }
  function first(): void {
    frontStack().driver.gotoCard(0);
  }
  function last(): void {
    const entry = frontStack();
    entry.driver.gotoCard(entry.stack.cards.length - 1);
  }
  function goTo({ card }: { card: number }): void {
    frontStack().driver.gotoCard(card - 1);
  }
  function count(): number {
    return frontStack().stack.cards.length;
  }
  function current(): number {
    return frontStack().stack.current + 1;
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

import * as browserVfs from "../../sdk/system/files.ts";
import type { SlideStack } from "./slide-types.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
