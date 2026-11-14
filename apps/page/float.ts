import { notify } from "../../sdk/system/notify.ts";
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
  accentColor as accent,
  windowColor as bgWindow,
  foregroundColor as fg,
  rgbColor as rgb,
  transparentColor as transparent,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal, type Signal } from "../../sdk/std/signal.ts";
import type { Rect } from "../../sdk/platform/renderer/types.ts";
import type { PageEntry } from "./driver.ts";

const FLOAT_LEFT = "left";
const FLOAT_RIGHT = "right";
const FLOAT_NONE = "none";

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
// 6px left of where the classic app draws them), and `noBorder()` rather
// than `border("none")` — the border family composes a shorthand, so the
// latter used to build `border: 1px solid none`, an invalid declaration the
// browser drops, silently leaving Button's default accent border in place.
function floatButton(key: string, current: Signal<string>) {
  return new Button()
    .minW(0)
    .w(26)
    .h(24)
    .noBorder()
    .background(transparent())
    .foreground(fg(0.85))
    .size(14)
    .lineHeight(1)
    .rounded(3)
    .cursor("pointer")
    .hover(new Style().background(accent(0.15)).foreground(fg()))
    .bindSelected(computed(() => current.get() === key))
    .selectedStyle(new Style().background(accent(0.3)).foreground(fg()));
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
    .toolbarRegion()
    .ariaLabel("Image layout")
    .absolute()
    .z(5)
    .flexRow()
    .gap(2)
    .p(2)
    .background(bgWindow())
    .border(accent(0.5))
    .rounded(4)
    .shadow(rgb(0, 0, 0, 0.3), 0, 2, 8)
    .foreground(fg())
    .bindHidden(hidden)
    .children([leftBtn, noneBtn, rightBtn]);

  const state: FloatState = { popover, hidden, current, embedId: null };
  popovers.set(entry, state);

  // pointerdown (not click) so the editor doesn't lose its selection before
  // the handler reads state.embedId.
  let applying = false;
  const apply = async (mode: string) => {
    if (!state.embedId || applying) return;
    applying = true;
    try {
      const id = await applyFloat(entry, state.embedId, mode);
      if (entry.win.isClosed()) return;
      state.embedId = id;
      current.set(mode);
      const rect = entry.surface?.embedRect(id);
      if (rect) position(entry, state, rect);
      entry.scheduleSaveOnFloat?.();
    } catch (error) {
      console.error("[page] object layout failed:", error);
      notify("Could not change object layout.", { title: "Page", timeout: 5000 });
    } finally {
      applying = false;
    }
  };
  for (const [btn, mode] of [
    [leftBtn, FLOAT_LEFT],
    [noneBtn, FLOAT_NONE],
    [rightBtn, FLOAT_RIGHT],
  ] as const) {
    btn.onPointer((event) => {
      if (event.phase !== "down") return;
      void apply(mode);
      return { type: "prevent-default" };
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
    // Any non-modifier key in the editor means the caret moved or the user
    // started typing — either way the embed is no longer the focus.
    surface.onKeys((k) => {
      if (hidden.get()) return;
      if (k.key === "Shift" || k.key === "Control" || k.key === "Meta" || k.key === "Alt") return;
      dismiss(entry, state);
    });
  }

  popover
    .onOutsidePress(() => {
      dismiss(entry, state);
    })
    .bindOutsidePress(computed(() => !hidden.get()));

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

async function applyFloat(entry: PageEntry, id: string, mode: string): Promise<string> {
  const surface = entry.surface;
  if (!surface) throw new Error("Page editor is unavailable");
  return surface.setEmbedLayout(
    id,
    mode === FLOAT_LEFT ? "left" : mode === FLOAT_RIGHT ? "right" : "inline",
  );
}

function syncActive(entry: PageEntry, state: FloatState): void {
  if (!state.embedId) return;
  const layout = entry.surface?.embedLayout(state.embedId) ?? "inline";
  state.current.set(layout === "inline" ? FLOAT_NONE : layout);
}

function position(entry: PageEntry, state: FloatState, target: Rect): void {
  const surface = entry.surface;
  if (!surface || state.hidden.get()) return;
  const host = surface.hostRect();
  const box = state.popover.measure();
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
