// view.ts — the Terminal window chrome as toolkit widgets: the tab strip (an
// `each()` row of tab widgets over the store's reactive tab list, each with a
// glyph + live-title label + close affordance; drag-reorderable via the shared
// toolkit `.reorderable()` / `.reorderItem()` pair — and, because every
// Terminal window's strip shares one drag mime, a tab can be dragged from one
// Terminal window straight into another's strip) and a "+" button, above ONE
// `.hostEl()` panes host that terminal-window.ts (the DOM driver) fills with the
// per-tab renderer screens. Zero app CSS — fluent widget styles + token colors
// only. The heavy half (renderers, WASI sessions, keyboard, focus, gutter) lives
// in the driver behind the host; this file only renders the store + dispatches
// intents.

import {
  RBox as TabBox,
  Label,
  Icon,
  GhostButton,
  ch,
  fg,
  bgButton,
  bgInput,
  bgWindow,
  inputColor as semanticInput,
  foregroundColor,
  inheritColor as inherit,
  each,
  computed,
  type WindowChrome,
  type RWidget as Widget,
} from "../../../sdk/gui/toolkit.ts";
import { Window } from "../../../sdk/gui/internal/legacy/window.ts";
import { Box } from "../../../sdk/gui/internal/legacy/box.ts";
import { tabGlyph, rendererLabel, providerById } from "./terminal-model.ts";
import type { TerminalStore, TerminalTab } from "./store.ts";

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
  onActivate(id: string): void;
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
  panesHost: Box;
}

export function buildTerminalView(
  chrome: WindowChrome,
  store: TerminalStore,
  opts: TerminalViewOpts,
): TerminalViewHandle {
  function renderTab(tab: TerminalTab): Widget {
    const active = computed(() => store.activeId.get() === tab.id);
    const label = new Label().bindText(tab.title).size(15).maxW(ch(16)).ellipsis();
    const closeBtn = new GhostButton()
      .w(16)
      .h(16)
      .padX(0)
      .rounded(3)
      .inlineFlex()
      .justify("center")
      .color(inherit())
      .opacity(0.55)
      .hover((s) => s.opacity(1).bg(foregroundColor(0.15)))
      .tabIndex(-1)
      .ariaLabel("Close tab")
      // Opt out of the tab's HTML5 drag so a press on close never lifts it.
      .noDrag()
      .child(new Icon("close").size(12))
      // pointerdown (not click) so the tab isn't activated first.
      .onPointerPress((event) => {
        event.preventDefault();
        event.consume();
        opts.onCloseTab(tab.id);
      });

    const provider = providerById(tab.shell);
    return new TabBox()
      .reorderItem(tab.id)
      .flexRow()
      .gap(6)
      .padL(10)
      .padR(8)
      .padY(4)
      .flexNone()
      .borderRight(foregroundColor(0.15))
      .color(foregroundColor(0.55))
      .cursor("pointer")
      .tooltip(`${provider?.label ?? tab.shell} · ${rendererLabel(tab.rendererKind)}`)
      .child(new Icon(tabGlyph(tab.shell)).size(13).opacity(0.7))
      .child(label)
      .child(closeBtn)
      .hover((s) => s.color(foregroundColor(0.85)).bg(foregroundColor(0.05)))
      .selected(active, (s) => s.color(foregroundColor(1)).bg(semanticInput()))
      .onClick(() => opts.onActivate(tab.id));
  }

  // The tab strip: an each()-driven row of tab widgets that grows to fill, with
  // the "+" button pinned at its right. items("stretch") so tabs fill the bar
  // height and their right dividers run full-height. reorderable() wires the
  // shared toolkit drag-reorder (sdk/gui/drag-reorder.ts) so other apps' tab
  // strips can reuse the same host/item pair.
  const tabsHost = new TabBox()
    .flexRow()
    .grow()
    .minW(0)
    .clip()
    .reorderable({
      mime: TAB_DRAG_MIME,
      onReorder: (srcId, targetId, after) => store.reorderTab(srcId, targetId, after),
      onAdopt: (srcId, targetId, after) => {
        // Dropping a tab here is an interaction with THIS window — raise it,
        // or the tab lands in a still-inactive (dimmed, unfocused) window.
        chrome.activate();
        opts.onAdoptTab(srcId, targetId, after);
      },
    });
  each(store.tabs, renderTab, tabsHost);

  const newBtn = new GhostButton()
    .flexNone()
    .w(30)
    .inlineFlex()
    .justify("center")
    .borderLeft(foregroundColor(0.1))
    .color(foregroundColor(0.6))
    .cursor("pointer")
    .hover((s) => s.color(foregroundColor()).bg(foregroundColor(0.08)))
    .ariaLabel("New tab")
    .child(new Icon("plus").size(15))
    .onClick((e) => opts.onNewTab({ left: e.left, bottom: e.bottom }))
    .onRightClick((e) => opts.onNewTabDefaults({ left: e.left, bottom: e.bottom }));

  const tabbar = new Box()
    .flexRow()
    .items("stretch")
    .flexNone()
    .bg(bgButton())
    .borderBottom(fg(0.15))
    .child(tabsHost)
    .child(newBtn);

  // The panes host — the driver mounts each tab's renderer screen absolutely
  // inside it. grow + minH(0) so the window resize flows into the terminal.
  const panesHost = new Box().grow().relative().minH(0).bg(bgInput());

  const root = new Window(chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .bg(bgWindow())
    .child(tabbar)
    .child(panesHost);

  return {
    root,
    panesHost,
  };
}
