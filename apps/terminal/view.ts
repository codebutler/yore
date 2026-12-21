// view.ts — the Terminal window as toolkit widgets: one `DocumentLayout` well
// (tab groups that split side by side or stacked, over the store's reactive
// tab list, plus the hosted per-tab panes) with a "+" button at the end of the
// focused group's strip. Every Terminal window's layout shares the drag key
// "terminal", so a tab can be dragged into another Terminal window, or off
// onto the desktop into a new one. Zero app CSS — fluent widget styles + token
// colors only. The driver hosts each semantic terminal pane through the
// layout's `pane()` seam.

import {
  Box,
  Icon,
  accentColor,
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
import { computed, signal, type Signal } from "../../sdk/std/signal.ts";
import { isTouch } from "../../sdk/system/environment.ts";
import type { ExtraKeyId } from "./mobile-keys.ts";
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
  /** Mobile extra-keys bar direct key press. */
  onExtraKey(key: ExtraKeyId): void;
  /** Mobile extra-keys bar quick paste. */
  onPaste(): void;
  /** Mobile extra-keys bar quick find toggle. */
  onFind(): void;
}

export interface TerminalViewHandle {
  root: Window;
  tabs: DocumentLayout<TerminalTab>;
  ctrlActive: Signal<boolean>;
  altActive: Signal<boolean>;
}

const DIRECT_EXTRA_KEYS: ReadonlyArray<{ id: ExtraKeyId; label: string; aria: string }> = [
  { id: "tab", label: "Tab", aria: "Tab key" },
  { id: "left", label: "←", aria: "Left arrow" },
  { id: "down", label: "↓", aria: "Down arrow" },
  { id: "up", label: "↑", aria: "Up arrow" },
  { id: "right", label: "→", aria: "Right arrow" },
  { id: "pipe", label: "|", aria: "Pipe" },
  { id: "slash", label: "/", aria: "Slash" },
  { id: "dash", label: "-", aria: "Dash" },
  { id: "tilde", label: "~", aria: "Tilde" },
];

function buildExtraKeysBar(
  ctrlActive: Signal<boolean>,
  altActive: Signal<boolean>,
  opts: Pick<TerminalViewOpts, "onExtraKey" | "onPaste" | "onFind">,
): Box {
  const keyButton = (label: string, aria: string, onPress: () => void) =>
    new Button(label)
      .look("ghost")
      .focusOnPress(false)
      .flexNone()
      .h(40)
      .minW(40)
      .padX(10)
      .rounded(4)
      .size(13)
      .border(foregroundColor(0.16))
      .background(foregroundColor(0.06))
      .foreground(foregroundColor())
      .cursor("pointer")
      .ariaLabel(aria)
      .onClick(onPress);

  const stickyButton = (label: string, aria: string, active: Signal<boolean>) =>
    new Button(label)
      .look("ghost")
      .focusOnPress(false)
      .flexNone()
      .h(40)
      .minW(46)
      .padX(10)
      .rounded(4)
      .size(13)
      .border(foregroundColor(0.16))
      .bindPressed(active)
      .bindBackground(computed(() => (active.get() ? accentColor() : foregroundColor(0.06))))
      .bindForeground(computed(() => (active.get() ? windowColor() : foregroundColor())))
      .cursor("pointer")
      .ariaLabel(aria)
      .onClick(() => {
        active.set(!active.get());
      });

  return new Box()
    .flexRow()
    .flexNone()
    .items("center")
    .gap(5)
    .padX(6)
    .padY(5)
    .scrollX()
    .borderTop(foregroundColor(0.14))
    .background(windowColor())
    .ariaLabel("Terminal extra keys")
    .children([
      keyButton("Esc", "Escape key", () => {
        opts.onExtraKey("esc");
      }),
      stickyButton("Ctrl", "Sticky Control modifier", ctrlActive),
      stickyButton("Alt", "Sticky Alt modifier", altActive),
      ...DIRECT_EXTRA_KEYS.map((k) =>
        keyButton(k.label, k.aria, () => {
          opts.onExtraKey(k.id);
        }),
      ),
      keyButton("Paste", "Paste from clipboard", () => {
        opts.onPaste();
      }),
      keyButton("Find", "Find in terminal", () => {
        opts.onFind();
      }),
    ]);
}

export function buildTerminalView(
  window: Window,
  store: TerminalStore,
  opts: TerminalViewOpts,
): TerminalViewHandle {
  const touch = isTouch();
  const ctrlActive = signal(false);
  const altActive = signal(false);

  const newBtn = new Button()
    .look("ghost")
    .flexNone()
    .w(touch ? 44 : 30)
    .minH(touch ? 38 : 0)
    .inlineFlex()
    .justify("center")
    .items("center")
    .borderLeft(foregroundColor(0.1))
    .foreground(foregroundColor(0.6))
    .cursor("pointer")
    .hover(new Style().foreground(foregroundColor()).background(foregroundColor(0.08)))
    .ariaLabel("New tab")
    .child(new Icon("plus").size(touch ? 18 : 15))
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
  if (touch) {
    root.child(buildExtraKeysBar(ctrlActive, altActive, opts));
  }
  return { root, tabs, ctrlActive, altActive };
}
