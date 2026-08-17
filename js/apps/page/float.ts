// Image float popover — when a clipart <img> or FancyText <svg> is selected in
// the editor, a small toolbar appears above it with Float-left / Inline /
// Float-right. The choice is applied as an inline style so it round-trips
// through the saved HTML.
//
// One popover per Page window, parked in the editor host's absolute layer
// (view.ts's `mountFloat`), which is the editor's positioned ancestor.
//
// It used to hold the embed ELEMENT and re-read `getBoundingClientRect()` off
// an editor `scroll` listener plus a `ResizeObserver` it owned. Both listeners
// now live in the platform (#627 Phase 5 stage 2): the surface reports the
// SELECTED embed's live geometry through `onEmbedGeometry`, and this file only
// re-anchors on each report. It holds an embed ID (a session-scoped value) and
// a `Rect` — never a node.

import {
  Box,
  Button,
  Icon,
  accent,
  bgWindow,
  computed,
  fg,
  signal,
  type Signal,
} from "../../../sdk/gui/toolkit.ts";
import type { Rect } from "../../../sdk/platform/dom.ts";
import type { PageEntry } from "./driver.ts";

const FLOAT_LEFT = "left";
const FLOAT_RIGHT = "right";
const FLOAT_NONE = "none";

// Also the `onOutsideClick` exemption selector. The toolbar's accessible
// identity is the same identity used by the platform hit test.
const POPOVER_SELECTOR = '[role="toolbar"][aria-label="Image layout"]';

interface FloatState {
  popover: Box;
  hidden: Signal<boolean>;
  current: Signal<string>;
  embedId: string | null;
}

const popovers = new WeakMap<PageEntry, FloatState>();

export function showFloatPopover(entry: PageEntry, embedId: string): void {
  const state = ensurePopover(entry);
  state.embedId = embedId;
  state.hidden.set(false);
  syncActive(entry, state);
  const rect = entry.surface?.embedRect(embedId);
  if (rect) position(entry, state, rect);
}

export function hideFloatPopover(entry: PageEntry): void {
  const state = popovers.get(entry);
  if (!state) return;
  dismiss(entry, state);
}

// The classic rule (`.write-float-btn`) set neither padding nor a border, so
// what PAINTED was base.css's button face minus those two: its `3px 12px`
// padding applied, and inside the 26px border-box width that padding is what
// places the chevron glyphs. Hence no `.p(0)` here (it would re-center them
// 6px left of where the classic app draws them), and `borderNone()` rather
// than `border("none")` — the border family composes a shorthand, so the
// latter used to build `border: 1px solid none`, an invalid declaration the
// browser drops, silently leaving Button's default accent border in place.
function floatButton(key: string, current: Signal<string>) {
  return new Button()
    .minW(0)
    .w(26)
    .h(24)
    .borderNone()
    .bg("transparent")
    .color(fg(0.85))
    .size(14)
    .lineHeight(1)
    .rounded(3)
    .cursor("pointer")
    .hover((s) => s.bg(accent(0.15)).color(fg()))
    .selected(
      computed(() => current.get() === key),
      (s) => s.bg(accent(0.3)).color(fg()),
    );
}

function ensurePopover(entry: PageEntry): FloatState {
  const existing = popovers.get(entry);
  if (existing) return existing;

  const hidden = signal(true);
  const current = signal(FLOAT_NONE);

  const leftBtn = floatButton(FLOAT_LEFT, current)
    .tooltip("Float left")
    .child(new Icon("chevron-left"));
  const noneBtn = floatButton(FLOAT_NONE, current).tooltip("Inline (no float)").text("·");
  const rightBtn = floatButton(FLOAT_RIGHT, current)
    .tooltip("Float right")
    .child(new Icon("chevron-right"));

  const popover = new Box()
    .attr("role", "toolbar")
    .attr("aria-label", "Image layout")
    .absolute()
    .z(5)
    .flexRow()
    .gap(2)
    .p(2)
    .bg(bgWindow())
    .border(accent(0.5))
    .rounded(4)
    .shadow("0 2px 8px rgb(0 0 0 / 0.3)")
    .color(fg())
    .bindHidden(hidden)
    .children([leftBtn, noneBtn, rightBtn]);

  const state: FloatState = { popover, hidden, current, embedId: null };
  popovers.set(entry, state);

  // pointerdown (not click) so the editor doesn't lose its selection before
  // the handler reads state.embedId.
  const apply = (mode: string) => {
    if (!state.embedId) return;
    applyFloat(entry, state.embedId, mode);
    current.set(mode);
    const rect = entry.surface?.embedRect(state.embedId);
    if (rect) position(entry, state, rect);
    entry.scheduleSaveOnFloat?.();
  };
  for (const [btn, mode] of [
    [leftBtn, FLOAT_LEFT],
    [noneBtn, FLOAT_NONE],
    [rightBtn, FLOAT_RIGHT],
  ] as const) {
    btn.on("pointerdown", (e) => {
      e.preventDefault();
      apply(mode);
    });
  }

  const surface = entry.surface;
  if (surface) {
    // The platform owns the editor scroll listener and the ResizeObserver; a
    // null report means the embed was deselected or left the document.
    surface.onEmbedGeometry((g) => {
      if (!g) {
        dismiss(entry, state);
        return;
      }
      state.embedId = g.id;
      if (!hidden.get()) position(entry, state, g.rect);
    });
    // Clicks outside the editor (toolbar, statusbar, another window, the
    // desktop) dismiss; clicks inside the editor are already routed through
    // the driver's embed-click handler, and the popover itself is exempt.
    surface.onOutsideClick({ exemptSelector: POPOVER_SELECTOR }, () => {
      if (!hidden.get()) dismiss(entry, state);
    });
    // Any non-modifier key in the editor means the caret moved or the user
    // started typing — either way the embed is no longer the focus.
    surface.onKeys((k) => {
      if (hidden.get()) return;
      if (k.key === "Shift" || k.key === "Control" || k.key === "Meta" || k.key === "Alt") return;
      dismiss(entry, state);
    });
  }

  entry.view.mountFloat(popover);
  return state;
}

function dismiss(entry: PageEntry, state: FloatState): void {
  // Idempotent: `setEmbedSelected(null)` re-reports geometry, which lands back
  // in the `onEmbedGeometry(null)` handler — without this guard the two would
  // bounce off each other forever.
  if (state.hidden.get() && state.embedId === null) return;
  state.hidden.set(true);
  // Clear the local id BEFORE deselecting: `setEmbedSelected(null)` re-reports
  // geometry, which lands right back here, and the guard above is only honest
  // once both halves of the state say "already dismissed".
  state.embedId = null;
  entry.surface?.setEmbedSelected(null);
}

function applyFloat(entry: PageEntry, id: string, mode: string): void {
  const surface = entry.surface;
  if (!surface) return;
  if (mode === FLOAT_LEFT) {
    surface.setEmbedStyle(id, "float", "left");
    surface.setEmbedStyle(id, "margin", "0 12px 8px 0");
  } else if (mode === FLOAT_RIGHT) {
    surface.setEmbedStyle(id, "float", "right");
    surface.setEmbedStyle(id, "margin", "0 0 8px 12px");
  } else {
    surface.setEmbedStyle(id, "float", "");
    surface.setEmbedStyle(id, "margin", "");
  }
  surface.setEmbedSelected(id);
}

function syncActive(entry: PageEntry, state: FloatState): void {
  if (!state.embedId) return;
  state.current.set(entry.surface?.embedStyle(state.embedId, "float") || FLOAT_NONE);
}

function position(entry: PageEntry, state: FloatState, target: Rect): void {
  const surface = entry.surface;
  if (!surface || state.hidden.get()) return;
  const host = surface.hostRect();
  const box = state.popover.rect();
  // Offset relative to the host. Place above the target; if there's no room
  // (target near the top of the editor), drop below it.
  const popH = box.height || 28;
  const popW = box.width || 110;
  let top = target.top - host.top - popH - 4;
  if (top < 4) top = target.bottom - host.top + 4;
  let left = target.left - host.left + target.width / 2 - popW / 2;
  left = Math.max(4, Math.min(host.width - popW - 4, left));
  state.popover.top(top).left(left);
}
