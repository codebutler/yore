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
// Chrome (popover container + buttons) is styled inline via
// `el.style.X = ...` — no per-app stylesheet involved. The `data-active`
// attribute drives the pressed-down look (toggled in syncActive); the
// button hover/active styles are recomputed inside `_syncBg` whenever
// the data-active or :hover state changes.

import { tooltip } from "../../tooltip.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";

const FLOAT_LEFT = "left";
const FLOAT_RIGHT = "right";
const FLOAT_NONE = "none";

const popovers = new WeakMap(); // entry → { popover, target, ... }

export function showFloatPopover(entry, element) {
  const state = ensurePopover(entry);
  state.target = element;
  state.popover.hidden = false;
  syncActive(state);
  position(state);
}

export function hideFloatPopover(entry) {
  const state = popovers.get(entry);
  if (!state) return;
  dismiss(state);
}

// Paint a float button's chrome — inline replacement for the deleted
// .write-float-btn rules. Hover + active styling reads off the live
// element state so the buttons match the deleted CSS hover/active rules.
function styleFloatBtn(btn) {
  btn.style.border = "none";
  btn.style.background = "transparent";
  btn.style.color = "rgb(var(--c-fg) / 0.85)";
  btn.style.width = "26px";
  btn.style.height = "24px";
  btn.style.fontSize = "14px";
  btn.style.lineHeight = "1";
  btn.style.cursor = "var(--cursor-pointer)";
  btn.style.borderRadius = "3px";

  const updateBg = () => {
    if (btn.dataset.active === "true") {
      btn.style.background = "rgb(var(--c-accent) / 0.3)";
      btn.style.color = "rgb(var(--c-fg))";
    } else if (btn.matches(":hover")) {
      btn.style.background = "rgb(var(--c-accent) / 0.15)";
      btn.style.color = "rgb(var(--c-fg))";
    } else {
      btn.style.background = "transparent";
      btn.style.color = "rgb(var(--c-fg) / 0.85)";
    }
  };
  btn._syncBg = updateBg;
  btn.addEventListener("mouseenter", updateBg);
  btn.addEventListener("mouseleave", updateBg);
}

function ensurePopover(entry) {
  const existing = popovers.get(entry);
  if (existing) return existing;

  const popover = document.createElement("div");
  // Popover chrome — absolute-positioned card above the selected image.
  // z-index 5 keeps it above editor content but well below cb-dialog
  // (10000+). Inline-styled because it lives inside the window's
  // shadow root, with no per-app sheet adopting CSS in.
  popover.style.position = "absolute";
  popover.style.zIndex = "5";
  popover.style.display = "flex";
  popover.style.gap = "2px";
  popover.style.padding = "2px";
  popover.style.background = "var(--bg-window)";
  popover.style.border = "1px solid rgb(var(--c-accent) / 0.5)";
  popover.style.borderRadius = "4px";
  popover.style.boxShadow = "0 2px 8px rgb(0 0 0 / 0.3)";
  popover.style.color = "rgb(var(--c-fg))";
  popover.hidden = true;

  const mk = (key, label, title, iconClass) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.float = key;
    styleFloatBtn(b);
    // Shadow-aware tooltip — the global data-tooltip/native-title scraper
    // can't see buttons inside the window's shadow root.
    tooltip(b, title);
    if (iconClass) {
      const ic = document.createElement("span");
      applyIconMaskStyle(ic, iconClass);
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
  // local origin (not the document, which shifts when cb-windows move).
  const host = entry.editor.parentNode;
  if (getComputedStyle(host).position === "static") {
    host.style.position = "relative";
  }
  host.appendChild(popover);

  const state = { popover, target: null, host };
  popovers.set(entry, state);

  // Button clicks: pointerdown so the editor doesn't lose its selection
  // before we read state.target.
  popover.addEventListener("pointerdown", (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const btn = /** @type {HTMLElement | null} */ (target.closest("button[data-float]"));
    if (!btn || !state.target) return;
    e.preventDefault();
    applyFloat(state.target, btn.dataset.float);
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
  entry.editor.addEventListener("scroll", onScroll);
  const ro = new ResizeObserver(() => {
    if (!state.popover.hidden) position(state);
  });
  ro.observe(entry.editor);

  // Document-level dismissal: clicks inside the editor are already
  // handled by index.js's click listener. This catches clicks outside
  // the editor (toolbar, status bar, other windows, desktop) so the
  // popover doesn't linger when focus moves elsewhere. Clicks inside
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
    if (path.includes(entry.editor)) return;
    dismiss(state);
  });

  // Any keydown in the editor implies the user moved the caret or
  // started typing — either way the image is no longer the focus,
  // so drop the selection + hide. Pure modifier presses (Shift on its
  // own, Ctrl/Cmd/Alt for a pending shortcut) don't qualify; wait
  // for the next key. Backspace/Delete on a selected image is
  // handled by the editor's own keydown in index.js — that runs
  // first and removes the element, so dismiss() here is a no-op
  // cleanup.
  entry.editor.addEventListener("keydown", (e) => {
    if (state.popover.hidden) return;
    if (e.key === "Shift" || e.key === "Control" || e.key === "Meta" || e.key === "Alt") return;
    dismiss(state);
  });

  return state;
}

function dismiss(state) {
  state.popover.hidden = true;
  state.target?.classList.remove("selected");
  state.target = null;
}

function applyFloat(el, mode) {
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

function syncActive(state) {
  if (!state.target) return;
  const current = state.target.style.float || FLOAT_NONE;
  for (const btn of state.popover.querySelectorAll("[data-float]")) {
    btn.dataset.active = String(btn.dataset.float === current);
    // Re-run the inline-style sync so active/hover paint stays in step
    // with the data-active flip (the CSS hover rules from the deleted
    // .write-float-btn[data-active="true"] selector now live in JS).
    btn._syncBg?.();
  }
}

function position(state) {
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
