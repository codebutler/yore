// The document History panel — one implementation for every document app.
//
// A document window gets it by installing a labeled history (see
// js/undo-history.ts: createHistory() already is one; Text adapts its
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
} from "../sdk/gui/toolkit.ts";
import { signal } from "../sdk/gui/reactive.ts";
import { followById } from "./follow-by-id.ts";
import { floatDockPanel } from "./gui-app.ts";
import { listVersionsById } from "./vfs/index.ts";
import { buildVersionPreview, formatSize } from "./version-history.ts";
import { restoreDocumentVersion } from "./document-window.ts";
import { activateWindow } from "./window-manager/index.ts";
import { semanticWindowHandle } from "./window-manager/semantic-window.ts";
import {
  getWindowHistory,
  getWindowRevert,
  onWindowHistoryChange,
  type WindowHistory,
} from "./window-manager/window-policy-state.ts";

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
  const timeline = signal<HistoryTimeline>(EMPTY_HISTORY_TIMELINE);
  const versions = signal<readonly HistoryPanelVersion[]>([]);
  const selectedVersion = signal<number | null>(null);
  const canRestore = signal(false);
  let rows: VersionListRow[] = [];
  let disposed = false;

  const refreshRestore = () => {
    const revert = getWindowRevert(win);
    canRestore.set(!!revert && (revert.enabled ? !!revert.enabled() : true));
  };

  // ── Steps: follow whichever history the window has right now ──
  let history: WindowHistory | null = null;
  let unsubscribe: (() => void) | null = null;
  const readTimeline = () => {
    timeline.set(history?.timeline?.() ?? EMPTY_HISTORY_TIMELINE);
    refreshRestore();
  };
  const bindHistory = () => {
    unsubscribe?.();
    unsubscribe = null;
    history = getWindowHistory(win);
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
    versions.set(
      next.map((v) => ({
        id: v.vid,
        label: `${new Date(v.ts).toLocaleString()} · ${formatSize(v.size)}`,
      })),
    );
    const selected = selectedVersion.get();
    if (selected !== null && !next.some((v) => v.vid === selected)) selectedVersion.set(null);
    refreshRestore();
  };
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
    persistKey: "document-history",
    onJump: (position) => {
      const h = getWindowHistory(win);
      h?.jumpTo?.(position);
      // An editor-backed history also reports through its change funnel;
      // reading here keeps the panel exact either way.
      readTimeline();
    },
    onSelectVersion: (vid) => {
      selectedVersion.set(vid);
      if (!inode) return;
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
      if (!row) return;
      void restoreDocumentVersion(win, vid, row.ts).then(() => {
        readTimeline();
        scheduleVersions();
      });
    },
  });
  // The share gate (revert.enabled) has no event of its own — re-read it
  // whenever the panel is used.
  panel.onFocusChange(() => refreshRestore());

  panel.own(() => {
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

const FLOAT_WIDTH = 250;
const FLOAT_GAP = 8;
// Room for a few steps, a few versions, and a preview.
const FLOAT_MIN_HEIGHT = 440;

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
  const frame = owner.frame();
  const height = Math.max(frame.height, FLOAT_MIN_HEIGHT);
  const rect = {
    x: frame.left + frame.width + FLOAT_GAP,
    y: frame.top,
    width: FLOAT_WIDTH,
    height,
  };
  let panel: HistoryPanel | null = null;
  let tool: Window | null = null;
  const close = () => {
    if (floats.get(owner) && tool) floats.delete(owner);
    panel?.dispose();
    panel = null;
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
      panel?.dispose();
      panel = null;
    },
  });
  panel = buildDocumentHistoryPanel(owner);
  tool.flexCol().child(panel.grow().minH(0));
  return tool;
}
