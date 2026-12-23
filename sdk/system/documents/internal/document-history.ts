import * as vfs from "../../files.ts";
// The document History panel — one implementation for every document app.
//
// A document window gets it by installing a labeled history (see
// sdk/lib/history.ts: createHistory() already is one; Text adapts its
// editor's stack with editorHistory()). From then on the shared chrome offers
// it: the titlebar document menu's "History" item and any toolbar button the
// app wires to `openDocumentHistory(window)` open the panel in a floating tool
// window OWNED by the document window — D2's floatDockPanel, so it stays above
// its owner, hides with it, and closes with it. An app that already has dock
// panels (Burst) docks the same panel instead: it declares a DockLayout panel
// whose content is `buildDocumentHistoryPanel(window)` and registers
// `setDocumentHistoryHost(window, show)` so the menu shows the dock panel.
//
// Everything here is policy over semantic values: the window's history and
// revert policies (window-policy-state.ts), the VFS version API, and the
// toolkit's HistoryPanel. No app code, no native handles.

import type { Window } from "../../../gui/toolkit.ts";
import {
  EMPTY_HISTORY_SAVED,
  EMPTY_HISTORY_TIMELINE,
  HistoryPanel,
  type HistoryPanelSaved,
  type HistoryPanelVersion,
  type HistoryTimeline,
} from "../../../gui/document-history.ts";
import { root, signal } from "../../../std/signal.ts";
import { followById } from "../../files/follow.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { floatDockPanel } from "../../windows/toolkit-app.ts";
import {
  listSessionsById,
  listVersionsById,
  type SessionInfo,
  type VersionListRow,
} from "../../files.ts";
import { versionsNotice as noticeOf } from "../../files/internal/real-file-versions.ts";
import { buildVersionPreview } from "./version-preview.ts";
import { nameDocumentVersion, restoreDocumentVersion } from "../../documents.ts";
import { appFaceOf } from "./app-face.ts";
import { askToClearHistory } from "./clear-history.ts";
import { earlierOffer as offerOf, takeOver } from "./earlier-versions.ts";
import { currentIdentity } from "../../identity.ts";
import { groupHistory, type SavedVersionView } from "./version-groups.ts";
import { documentVersions } from "./version-availability.ts";
import { workingArea } from "../../windows/internal/index.ts";
import { historyFloatRect } from "./history-float-placement.ts";
import { desktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { windowsWorkerTransport } from "../../windows/internal/transport.ts";
import {
  getWindowHistory,
  getWindowRevert,
  onWindowHistoryChange,
  type WindowHistory,
} from "../../windows/internal/window-policy-state.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { documentsWorkerTransport } from "./transport.ts";

// `localStorage["yore.history.panelDebug"]="1"` traces the panel's wiring:
// which history it follows, every timeline it reads, jumps, restores, and
// its teardown.
function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.history.panelDebug") === "1") console.log("[history-panel]", ...args);
}

let panelSerial = 0;

const ROLE_WORD = { start: "start", end: "end", step: "" } as const;

function panelVersion(v: SavedVersionView, inSession: boolean): HistoryPanelVersion {
  const role = inSession ? ROLE_WORD[v.role] : "";
  if (v.name) {
    return {
      id: v.vid,
      label: v.name,
      detail: role ? `${v.when} · ${role}` : v.when,
      icon: "bookmark",
    };
  }
  return { id: v.vid, label: v.when, ...(role ? { detail: role } : {}) };
}

/** The panel's Saved tier from the Files API's rows. */
export function savedGroups(
  rows: readonly VersionListRow[],
  sessions: readonly SessionInfo[],
  now = Date.now(),
): HistoryPanelSaved {
  const g = groupHistory(rows, sessions, {
    now,
    apps: appFaceOf,
    self: currentIdentity()?.pubkey ?? null,
  });
  return {
    named: g.named.map((v) => panelVersion(v, false)),
    sessions: g.sessions.map((s) => ({
      id: s.sid,
      label: s.appName,
      detail: `${s.range} · ${s.summary}`,
      icon: s.appIcon,
      versions: s.versions.map((v) => panelVersion(v, true)),
      collapsed: s.collapsed.map((v) => panelVersion(v, true)),
      startVersion: s.startVid,
    })),
    older: g.loose.map((v) => panelVersion(v, false)),
  };
}

// How long to let a burst of saves settle before re-listing versions.
const VERSION_REFRESH_MS = 400;

/** The History panel for a document window, fully wired: it follows the
 *  window's history (and a swap of it), lists the file's saved versions,
 *  previews and restores them. Disposing the widget tears it all down. */
export function buildDocumentHistoryPanel(win: Window): HistoryPanel {
  // Its own reactive scope, released with the widget: the caller may be a
  // menu action (no owner) or a render pass (an owner that re-runs).
  return root((dispose) => {
    const panel = wirePanel(win);
    panel.own(dispose);
    return panel;
  });
}

function wirePanel(win: Window): HistoryPanel {
  const timeline = signal<HistoryTimeline>(EMPTY_HISTORY_TIMELINE);
  const saved = signal<HistoryPanelSaved>(EMPTY_HISTORY_SAVED);
  const selectedVersion = signal<number | null>(null);
  const selectedSession = signal<string | null>(null);
  let sessions: SessionInfo[] = [];
  const canRestore = signal(false);
  // The file's filesystem keeps no versions (ENOTSUP): a real Mac file.
  const versionsUnavailable = signal(false);
  const versionsNotice = signal<string | null>(null);
  const earlierOffer = signal<string | null>(null);
  let rows: VersionListRow[] = [];
  let disposed = false;
  const serial = ++panelSerial;

  const refreshRestore = () => {
    const revert = getWindowRevert(win);
    canRestore.set(!!revert && (revert.enabled ? revert.enabled() : true));
  };
  dbg(serial, "build", windowSystem(win).instanceKey());

  // ── Steps: follow whichever history the window has right now ──
  let history: WindowHistory | null = null;
  let unsubscribe: (() => void) | null = null;
  const readTimeline = () => {
    const next = history?.timeline?.() ?? EMPTY_HISTORY_TIMELINE;
    dbg(serial, "timeline", next.position, "/", next.steps.length, next.enabled ? "" : "(off)");
    timeline.set(next);
    refreshRestore();
  };
  const bindHistory = () => {
    unsubscribe?.();
    unsubscribe = null;
    history = getWindowHistory(win);
    dbg(serial, "bind history", !!history, history?.timeline ? "labeled" : "unlabeled");
    if (history?.subscribe) unsubscribe = history.subscribe(readTimeline);
    readTimeline();
  };
  const stopHistoryChange = onWindowHistoryChange(win, bindHistory);
  bindHistory();

  // ── Saved versions ──
  const inode = windowSystem(win).instanceKey();
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let listRequest = 0;
  const refreshVersions = async () => {
    if (!inode) return;
    const request = ++listRequest;
    const listed = await documentVersions(() => listVersionsById(String(inode)));
    let nextSessions: SessionInfo[] = [];
    if (listed !== null) {
      try {
        nextSessions = await listSessionsById(String(inode));
      } catch {}
    }
    const [notice, offer] =
      listed === null
        ? [null, null]
        : await Promise.all([noticeOf(String(inode)), offerOf(String(inode))]);
    if (disposed || request !== listRequest) return;
    versionsUnavailable.set(listed === null);
    versionsNotice.set(notice);
    earlierOffer.set(offer);
    rows = listed ?? [];
    sessions = nextSessions;
    listVersions();
  };
  // The Saved tier: named versions, then the file's sessions (this one
  // included — its start is where the Now tier begins), then anything older.
  function listVersions() {
    saved.set(savedGroups(rows, sessions));
    dbg(serial, "saved", rows.length, "versions,", sessions.length, "sessions");
    const selected = selectedVersion.get();
    if (selected !== null && !rows.some((v) => v.vid === selected)) selectedVersion.set(null);
    const sid = selectedSession.get();
    if (sid !== null && !saved.get().sessions.some((g) => g.id === sid)) selectedSession.set(null);
    refreshRestore();
  }
  const scheduleVersions = () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refreshVersions();
    }, VERSION_REFRESH_MS);
  };
  // Every save of the record can add a version.
  const unfollow = inode
    ? followById(vfs, String(inode), { onChange: scheduleVersions })
    : () => {};
  void refreshVersions();

  let previewRequest = 0;
  const panel: HistoryPanel = new HistoryPanel({
    timeline,
    saved,
    selectedVersion,
    selectedSession,
    canRestore,
    versionsUnavailable,
    versionsNotice,
    earlierOffer,
    onSelectSession: (sid) => {
      selectedSession.set(sid);
    },
    onRevertSession: (sid) => {
      const group = saved.get().sessions.find((g) => g.id === sid);
      const start = group?.startVersion;
      const row = rows.find((v) => v.vid === start);
      dbg(serial, "revert session", sid, start);
      if (!row) return;
      void restoreDocumentVersion(win, row.vid, row.ts, row.label).then(() => {
        selectedSession.set(null);
        readTimeline();
        scheduleVersions();
      });
    },
    onNameVersion: (vid) => {
      const row = rows.find((v) => v.vid === vid);
      void nameDocumentVersion(win, vid, row?.label).then(scheduleVersions);
    },
    onNameCurrent: () => void nameDocumentVersion(win).then(scheduleVersions),
    ...(inode
      ? {
          onTakeOver: () =>
            void takeOver(String(inode), win).then((taken) => {
              if (taken) void refreshVersions();
            }),
          onClear: () =>
            void askToClearHistory(String(inode), win).then((cleared) => {
              if (cleared) void refreshVersions();
            }),
        }
      : {}),
    onJump: (position) => {
      dbg(serial, "jump", position);
      const h = getWindowHistory(win);
      h?.jumpTo?.(position);
      // An editor-backed history also reports through its change funnel;
      // reading here keeps the panel exact either way.
      readTimeline();
    },
    onSelectVersion: (vid) => {
      selectedVersion.set(vid);
      if (vid === null || !inode) return;
      const request = ++previewRequest;
      void buildVersionPreview(String(inode), vid).then((preview) => {
        if (disposed || request !== previewRequest || selectedVersion.get() !== vid) {
          preview.dispose();
          return;
        }
        panel.setPreview(preview);
      });
    },
    onRestore: (vid) => {
      const row = rows.find((v) => v.vid === vid);
      dbg(serial, "restore", vid, !!row);
      if (!row) return;
      void restoreDocumentVersion(win, vid, row.ts, row.label).then(() => {
        // The restore is now the current step; select it, not the version.
        selectedVersion.set(null);
        readTimeline();
        scheduleVersions();
      });
    },
  });
  // The share gate (revert.enabled) has no event of its own — re-read it
  // whenever the panel is used.
  panel.onFocusChange(() => {
    refreshRestore();
  });

  panel.own(() => {
    dbg(serial, "dispose");
    disposed = true;
    stopHistoryChange();
    unsubscribe?.();
    unfollow();
    if (refreshTimer) clearTimeout(refreshTimer);
  });
  return panel;
}

// ── Where the panel lives ──

const hosts = new WeakMap<Window, () => void>();
const floats = new WeakMap<Window, Promise<Window | null>>();

/** An app that docks the History panel itself (Burst's DockLayout) says how
 *  to show it; the document menu and `openDocumentHistory` then use that
 *  instead of a floating tool window. */
export function setDocumentHistoryHost(win: Window, show: (() => void) | null): void {
  if (show) hosts.set(win, show);
  else hosts.delete(win);
  documentsWorkerTransport()?.setDocumentHistoryHost(win, show);
}

/** True when the window's history names its steps — the panel has content. */
export function hasDocumentHistory(win: Window): boolean {
  return !!getWindowHistory(win)?.timeline;
}

/** Show the History panel for a document window: the app's own host when it
 *  docks one, otherwise a floating tool window owned by the document window
 *  (raised if it is already open). */
export async function openDocumentHistory(win: Window): Promise<void> {
  const host = hosts.get(win);
  if (host) {
    host();
    return;
  }
  const existing = floats.get(win);
  if (existing) {
    const tool = await existing;
    if (tool && tool.lifecycle === "mounted") {
      const remoteWindows = windowsWorkerTransport();
      if (remoteWindows?.bringToFront) remoteWindows.bringToFront(tool);
      else desktopWindowSystem().bringToFront(tool);
      return;
    }
  }
  const opening = openFloat(win);
  floats.set(win, opening);
  await opening;
}

async function openFloat(owner: Window): Promise<Window | null> {
  const rect = historyFloatRect(owner.frame(), workingArea());
  let panel: HistoryPanel | null = null;
  let tool: Window | null = null;
  let stopFollowing: (() => void) | null = null;
  const release = () => {
    stopFollowing?.();
    stopFollowing = null;
    panel?.dispose();
    panel = null;
  };
  const close = () => {
    if (floats.get(owner) && tool) floats.delete(owner);
    release();
    if (tool) floatDockPanel.close(tool);
  };
  tool = await floatDockPanel.open({
    owner,
    panel: "history",
    title: "History",
    icon: "clock",
    rect,
    onClose: close,
    onOwnerClose: () => {
      floats.delete(owner);
      release();
    },
  });
  panel = buildDocumentHistoryPanel(owner);
  tool.flexCol().child(panel.grow().minH(0));
  stopFollowing = followOwner(owner, tool);
  return tool;
}

// The History float travels with its document: live while the owner's
// titlebar is dragged, and by the settled delta for any other move.
type FrameRect = ReturnType<Window["frame"]>;

function followOwner(owner: Window, tool: Window): () => void {
  let ownerAt = owner.frame();
  let dragBase: { owner: FrameRect; tool: FrameRect } | null = null;
  const moveTool = (left: number, top: number) => {
    if (tool.lifecycle === "mounted") tool.setGeometry({ left, top });
  };
  return windowSystem(owner).onFrameEvent((event) => {
    if (tool.lifecycle !== "mounted") return;
    if (event.type === "drag-start") {
      dragBase = { owner: ownerAt, tool: tool.frame() };
    } else if (event.type === "drag-move" && dragBase) {
      moveTool(
        dragBase.tool.left + event.gesture.delta.x,
        dragBase.tool.top + event.gesture.delta.y,
      );
    } else if (event.type === "geometry-settled") {
      const base = dragBase ?? { owner: ownerAt, tool: tool.frame() };
      dragBase = null;
      const dx = event.frame.left - base.owner.left;
      const dy = event.frame.top - base.owner.top;
      if (dx || dy) moveTool(base.tool.left + dx, base.tool.top + dy);
      ownerAt = event.frame;
    }
  });
}
