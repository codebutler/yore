// Image float popover — when a clipart <img> or FancyText <svg> is
// selected in the editor, a small toolbar appears above it with
// Float-left / Inline / Float-right buttons. Applies the choice as
// inline style so it round-trips through the saved HTML.
//
// One popover per Write window, lazily created and parked inside the
// .write-body container (which is the editor's positioned ancestor).
// Repositioned on selection change, on editor scroll, and on window
// resize.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.
// `entry` is the shared PageEntry from page-window.ts.

import { tooltip } from "../../tooltip.ts";
import type { PageEntry } from "./page-window.ts";

const FLOAT_LEFT = "left";
const FLOAT_RIGHT = "right";
const FLOAT_NONE = "none";

// The float target is either a clipart <img> or a FancyText <svg>.
type FloatTarget = HTMLElement | SVGElement;

interface FloatState {
  popover: HTMLDivElement;
  target: FloatTarget | null;
  host: HTMLElement;
}

const popovers = new WeakMap<PageEntry, FloatState>();

export function showFloatPopover(entry: PageEntry, element: FloatTarget): void {
  const state = ensurePopover(entry);
  state.target = element;
  state.popover.hidden = false;
  syncActive(state);
  position(state);
}

export function hideFloatPopover(entry: PageEntry): void {
  const state = popovers.get(entry);
  if (!state) return;
  dismiss(state);
}

function ensurePopover(entry: PageEntry): FloatState {
  const existing = popovers.get(entry);
  if (existing) return existing;

  const popover = document.createElement("div");
  popover.className = "write-float-popover";
  popover.hidden = true;

  const mk = (key: string, label: string | null, title: string, iconClass?: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "write-float-btn";
    b.dataset.float = key;
    // Shadow-aware tooltip — the global data-tooltip/native-title scraper
    // can't see buttons inside the window's shadow root.
    tooltip(b, title);
    if (iconClass) {
      const ic = document.createElement("span");
      ic.className = "px-icon " + iconClass;
      b.appendChild(ic);
    } else {
      b.textContent = label;
    }
    return b;
  };
  const leftBtn = mk(FLOAT_LEFT, null, "Float left", "px-chevron-left");
  const noneBtn = mk(FLOAT_NONE, "·", "Inline (no float)");
  const rightBtn = mk(FLOAT_RIGHT, null, "Float right", "px-chevron-right");
  popover.append(leftBtn, noneBtn, rightBtn);

  // Anchor inside .write-body so positioning is relative to a known
  // local origin (not the document, which shifts when yore-windows move).
  const editor = entry.editor!;
  const host = editor.parentNode as HTMLElement;
  if (getComputedStyle(host).position === "static") {
    host.style.position = "relative";
  }
  host.appendChild(popover);

  const state: FloatState = { popover, target: null, host };
  popovers.set(entry, state);

  // Button clicks: pointerdown so the editor doesn't lose its selection
  // before we read state.target.
  popover.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLButtonElement>("button[data-float]");
    if (!btn || !state.target) return;
    e.preventDefault();
    applyFloat(state.target, btn.dataset.float!);
    syncActive(state);
    position(state);
    entry.scheduleSaveOnFloat?.();
  });

  // Reposition on editor scroll + window resize so the popover stays
  // glued to its target. Selection-change/click paths refresh too,
  // but scroll happens without a fresh click.
  const onScroll = () => {
    if (!state.popover.hidden) position(state);
  };
  editor.addEventListener("scroll", onScroll);
  const ro = new ResizeObserver(() => {
    if (!state.popover.hidden) position(state);
  });
  ro.observe(editor);

  // Document-level dismissal: clicks inside the editor are already
  // handled by page-window.ts's click listener. This catches clicks
  // outside the editor (toolbar, status bar, other windows, desktop) so
  // the popover doesn't linger when focus moves elsewhere. Clicks inside
  // the popover itself are exempt.
  //
  // The popover + editor live inside the window's shadow root, so a
  // document-level e.target retargets to the shadow HOST — contains()
  // on the in-shadow nodes would then miss every in-editor click and
  // dismiss the popover the instant it opens. Walk the composed path
  // (which crosses the boundary and carries the real target) instead.
  document.addEventListener("mousedown", (e) => {
    if (state.popover.hidden) return;
    const path = e.composedPath();
    if (path.includes(state.popover)) return;
    if (path.includes(editor)) return;
    dismiss(state);
  });

  // Any keydown in the editor implies the user moved the caret or
  // started typing — either way the image is no longer the focus, so
  // drop the selection + hide. Pure modifier presses (Shift on its own,
  // Ctrl/Cmd/Alt for a pending shortcut) don't qualify; wait for the next
  // key. Backspace/Delete on a selected image is handled by the editor's
  // own keydown in page-window.ts — that runs first and removes the
  // element, so dismiss() here is a no-op cleanup.
  editor.addEventListener("keydown", (e) => {
    if (state.popover.hidden) return;
    if (e.key === "Shift" || e.key === "Control" || e.key === "Meta" || e.key === "Alt") return;
    dismiss(state);
  });

  return state;
}

function dismiss(state: FloatState): void {
  state.popover.hidden = true;
  state.target?.classList.remove("selected");
  state.target = null;
}

function applyFloat(el: FloatTarget, mode: string): void {
  if (mode === FLOAT_LEFT) {
    el.style.float = "left";
    el.style.margin = "0 12px 8px 0";
  } else if (mode === FLOAT_RIGHT) {
    el.style.float = "right";
    el.style.margin = "0 0 8px 12px";
  } else {
    el.style.float = "";
    el.style.margin = "";
  }
  el.classList.add("selected");
}

function syncActive(state: FloatState): void {
  if (!state.target) return;
  const current = state.target.style.float || FLOAT_NONE;
  for (const btn of state.popover.querySelectorAll<HTMLElement>("[data-float]")) {
    btn.dataset.active = String(btn.dataset.float === current);
  }
}

function position(state: FloatState): void {
  if (!state.target || state.popover.hidden) return;
  const targetRect = state.target.getBoundingClientRect();
  const hostRect = state.host.getBoundingClientRect();
  // Offset relative to host. Place above the target; if there's no
  // room (target near the top of the editor), drop below it.
  const popH = state.popover.offsetHeight || 28;
  const popW = state.popover.offsetWidth || 110;
  let top = targetRect.top - hostRect.top - popH - 4;
  if (top < 4) top = targetRect.bottom - hostRect.top + 4;
  let left = targetRect.left - hostRect.left + targetRect.width / 2 - popW / 2;
  left = Math.max(4, Math.min(hostRect.width - popW - 4, left));
  state.popover.style.top = top + "px";
  state.popover.style.left = left + "px";
}
