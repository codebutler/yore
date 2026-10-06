// view.ts — the Terminal window as toolkit widgets: one `DocumentTabs` well
// (the strip of tab rows over the store's reactive tab list, plus the hosted
// per-tab panes) with a "+" button as its trailing affordance. Because every
// Terminal window's strip shares one drag mime, a tab can be dragged from one
// Terminal window straight into another's strip. Zero app CSS — fluent widget
// styles + token colors only. The driver hosts each semantic terminal pane
// through the well's `pane()` seam.

import {
  DocumentTabs,
  computed,
  GhostButton,
  Icon,
  foregroundColor,
  windowColor,
  type Window,
  Style,
} from "../../sdk/gui/toolkit.ts";
import type { TerminalStore } from "./store.ts";

export interface MenuBounds {
  left: number;
  bottom: number;
}

/** Shared across every Terminal window's tab strip (rather than the
 *  auto-minted per-strip mime) so a tab dragged out of one window is a legal
 *  drop in another's strip — and still never collides with a VFS/file drag or
 *  another app's reorderable strip. */
const TAB_DRAG_MIME = "application/x-yore-terminal-tab";

export interface TerminalViewOpts {
  onCloseTab(id: string): void;
  /** A tab dragged in from ANOTHER Terminal window landed here (targetId null
   *  = dropped past the last tab). */
  onAdoptTab(srcId: string, targetId: string | null, after: boolean): void;
  /** "+" left-click — open the new-tab provider menu at these bounds. */
  onNewTab(bounds: MenuBounds): void;
  /** "+" right-click — open the persisted defaults menu at these bounds. */
  onNewTabDefaults(bounds: MenuBounds): void;
}

export interface TerminalViewHandle {
  root: Window;
  tabs: DocumentTabs;
}

export function buildTerminalView(
  window: Window,
  store: TerminalStore,
  opts: TerminalViewOpts,
): TerminalViewHandle {
  const newBtn = new GhostButton()
    .flexNone()
    .w(30)
    .inlineFlex()
    .justify("center")
    .borderLeft(foregroundColor(0.1))
    .foreground(foregroundColor(0.6))
    .cursor("pointer")
    .hover(new Style().foreground(foregroundColor()).background(foregroundColor(0.08)))
    .ariaLabel("New tab")
    .child(new Icon("plus").size(15))
    .onClick((e) => opts.onNewTab({ left: e.left, bottom: e.bottom }))
    .onRightClick((e) => opts.onNewTabDefaults({ left: e.left, bottom: e.bottom }));

  // The tab well: strip + hosted panes. The driver supplies each pane through
  // `content()` and re-fits on `onActivate` (both wired in terminal-window.ts,
  // which owns pane lifetime).
  const tabs = new DocumentTabs()
    .grow()
    .minH(0)
    // The strip takes plain records; each row follows its tab's live title.
    .bindTabs(
      computed(() =>
        store.tabs.get().map((tab) => ({
          id: tab.id,
          title: tab.title.get(),
          icon: tab.icon,
          tooltip: tab.tooltip,
        })),
      ),
    )
    .bindActiveTab(store.activeId)
    .onActivate((id) => store.activeId.set(id))
    .onClose((id) => opts.onCloseTab(id))
    .onReorder((srcId, targetId, after) => store.reorderTab(srcId, targetId, after))
    .onAdopt((srcId, targetId, after) => {
      // Dropping a tab here is an interaction with THIS window — raise it,
      // or the tab lands in a still-inactive (dimmed, unfocused) window.
      window.activate();
      opts.onAdoptTab(srcId, targetId, after);
    })
    .dragMime(TAB_DRAG_MIME)
    .trailing(newBtn);

  const root = window;
  root.flexCol().boxBorder().fill().background(windowColor()).child(tabs);
  return { root, tabs };
}
