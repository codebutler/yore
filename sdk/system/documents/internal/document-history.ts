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

import {
  EMPTY_HISTORY_TIMELINE,
  HistoryPanel,
  type HistoryPanelVersion,
  type HistoryTimeline,
  type Window,
} from "../../../gui/toolkit.ts";
import { root, signal } from "../../../std/signal.ts";
import { followById } from "../../files/follow.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { floatDockPanel } from "../../windows/toolkit-app.ts";
import { listVersionsById } from "../../files.ts";
import { buildVersionPreview, formatSize } from "../../../../shell/file-manager/version-history.ts";
import { restoreDocumentVersion } from "../../documents.ts";
import { activateWindow, workingArea } from "../../windows/internal/index.ts";
import { historyFloatRect } from "./history-float-placement.ts";
import { semanticWindowHandle } from "../../windows/internal/semantic-window.ts";
import {
  getWindowHistory,
  getWindowRevert,
  onWindowHistoryChange,
  type WindowHistory,
} from "../../windows/internal/window-policy-state.ts";

// `localStorage["yore.history.panelDebug"]="1"` traces the panel's wiring:
// which history it follows, every timeline it reads, jumps, restores, and
// its teardown.
function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.history.panelDebug") === "1") console.log("[history-panel]", ...args);
}

let panelSerial = 0;

interface VersionListRow {
  vid: number;
  ts: number;
  size: number;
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
  const versions = signal<readonly HistoryPanelVersion[]>([]);
  const selectedVersion = signal<number | null>(null);
  const canRestore = signal(false);
  let rows: VersionListRow[] = [];
  let disposed = false;
  const serial = ++panelSerial;

  const refreshRestore = () => {
    const revert = getWindowRevert(win);
    canRestore.set(!!revert && (revert.enabled ? !!revert.enabled() : true));
  };
  dbg(serial, "build", win.instanceKey());

  // ── Steps: follow whichever history the window has right now ──
  let history: WindowHistory | null = null;
  let unsubscribe: (() => void) | null = null;
  const readTimeline = () => {
    const next = history?.timeline?.() ?? EMPTY_HISTORY_TIMELINE;
    dbg(serial, "timeline", next.position, "/", next.steps.length, next.enabled ? "" : "(off)");
    const restarted = next.startedAt !== timeline.get().startedAt;
    timeline.set(next);
    // A cleared history starts later: more saved versions now precede it.
    if (restarted) listVersions();
    else refreshRestore();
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
  const inode = win.instanceKey();
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let listRequest = 0;
  const refreshVersions = async () => {
    if (!inode) return;
    const request = ++listRequest;
    let next: VersionListRow[] = [];
    try {
      next = (await listVersionsById(String(inode))) as VersionListRow[];
    } catch {}
    if (disposed || request !== listRequest) return;
    rows = next;
    listVersions();
  };
  // One list: the versions saved before the steps start, oldest first, sit
  // above them. Versions saved since are autosaves of the steps themselves.
  function listVersions() {
    const startedAt = timeline.get().startedAt ?? Number.POSITIVE_INFINITY;
    const earlier = rows.filter((v) => v.ts < startedAt).reverse();
    versions.set(
      earlier.map((v) => ({
        id: v.vid,
        label: `${new Date(v.ts).toLocaleString()} · ${formatSize(v.size)}`,
      })),
    );
    const selected = selectedVersion.get();
    if (selected !== null && !earlier.some((v) => v.vid === selected)) selectedVersion.set(null);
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
  const unfollow = inode ? followById(String(inode), { onChange: scheduleVersions }) : () => {};
  void refreshVersions();

  let previewRequest = 0;
  const panel: HistoryPanel = new HistoryPanel({
    timeline,
    versions,
    selectedVersion,
    canRestore,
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
      void restoreDocumentVersion(win, vid, row.ts).then(() => {
        // The restore is now the current step; select it, not the version.
        selectedVersion.set(null);
        readTimeline();
        scheduleVersions();
      });
    },
  });
  // The share gate (revert.enabled) has no event of its own — re-read it
  // whenever the panel is used.
  panel.onFocusChange(() => refreshRestore());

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
      const handle = semanticWindowHandle(tool);
      if (handle) activateWindow(handle);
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
  return owner.onFrameEvent((event) => {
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
