// view.ts — the Terminal window as toolkit widgets: one `DocumentLayout` well
// (tab groups that split side by side or stacked, over the store's reactive
// tab list, plus the hosted per-tab panes) with a "+" button at the end of the
// focused group's strip. Every Terminal window's layout shares the drag key
// "terminal", so a tab can be dragged into another Terminal window, or off
// onto the desktop into a new one. Zero app CSS — fluent widget styles + token
// colors only. The driver hosts each semantic terminal pane through the
// layout's `pane()` seam.

import {
  Icon,
  foregroundColor,
  windowColor,
  type Window,
  Style,
  Button,
} from "../../sdk/gui/toolkit.ts";
import {
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentTearOffRequest,
} from "../../sdk/gui/document-layout.ts";
import type { TerminalStore, TerminalTab } from "./store.ts";

export interface MenuBounds {
  left: number;
  bottom: number;
}

/** Shared by every Terminal window's layout, so a tab dragged out of one
 *  window is a legal drop in another's — and in no other app's. */
const TAB_DRAG_KEY = "terminal";

export interface TerminalViewOpts {
  onCloseTab(id: string): void;
  /** A tab dragged in from ANOTHER Terminal window landed here: move its
   *  record (and live session) into this window. The layout places it. */
  onAdoptTab(request: DocumentAdoptRequest): void;
  /** Opens a new Terminal window for a tab torn off onto the desktop. */
  windowHost: (request: DocumentTearOffRequest) => void;
  /** "+" left-click — open the new-tab provider menu at these bounds. */
  onNewTab(bounds: MenuBounds): void;
  /** "+" right-click — open the persisted defaults menu at these bounds. */
  onNewTabDefaults(bounds: MenuBounds): void;
}

export interface TerminalViewHandle {
  root: Window;
  tabs: DocumentLayout<TerminalTab>;
}

export function buildTerminalView(
  window: Window,
  store: TerminalStore,
  opts: TerminalViewOpts,
): TerminalViewHandle {
  const newBtn = new Button()
    .look("ghost")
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
    .onClick((e) => {
      opts.onNewTab({ left: e.left, bottom: e.bottom });
    })
    .onRightClick((e) => {
      opts.onNewTabDefaults({ left: e.left, bottom: e.bottom });
    });

  // The tab well: groups of strips + hosted panes. The driver supplies each
  // pane through `pane()` and re-fits on `onActivate` (both wired in
  // terminal-window.ts, which owns pane lifetime). The layout raises this
  // window when a tab from another one lands here.
  const tabs = new DocumentLayout<TerminalTab>({ key: TAB_DRAG_KEY })
    .grow()
    .minH(0)
    .bindTabs(store.tabs)
    .bindActiveTab(store.activeId)
    .onClose((id) => {
      opts.onCloseTab(id);
    })
    .onAdopt((request) => {
      opts.onAdoptTab(request);
    })
    .onTearOff(opts.windowHost)
    .trailing(newBtn);

  const root = window;
  root.flexCol().boxBorder().fill().background(windowColor()).child(tabs);
  return { root, tabs };
}
