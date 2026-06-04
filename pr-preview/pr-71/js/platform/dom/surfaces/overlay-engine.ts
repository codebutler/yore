// Overlay engine (DOM target) — body-level toast notifications.
//
// Surfaces a transient body-level toast ABOVE all windows. The compartment
// supplies only scalar strings, an optional numeric duration, and an optional
// argument-less callback (the ToastOpts contract). The engine builds the toast
// host-side, realizes it via mountInBody (the established body-float seam), and
// owns the auto-dismiss timer.
//
// REUSED SEAM: ./renderer/renderer.ts:mountInBody — the established body-float
// layer seam (returns {el, contentEl, dispose}; realizes under globalCss;
// position:fixed wrapper). The SAME seam menus, context menus, and modal dialogs
// use. HOST realm (DOM allowed).
//
// SES SAFETY — inert-data contract (preserved verbatim from the facade):
//   INTO the host:  string text, string action.label, number durationMs,
//     inert `onAction()` (no args, no return that matters).
//   OUT to compartment: a { dismiss(): void } handle — one void-returning
//     closure, nothing else.
//   onAction is called with ZERO arguments (no click Event is forwarded), so
//   there is no event object for the compartment to walk.
import { mountInBody } from "/js/platform/dom/renderer/renderer.ts";
import { globalCss } from "/js/platform/dom/renderer/global-emotion.ts";
import { Z } from "/js/runtime/chrome-host/window-manager/focus-stack.ts";
import type { ToastOpts, ToastHandle } from "/js/platform/contract/overlay.ts";

// Toast stack offset so multiple simultaneous toasts don't overlap.
let stackOffset = 0;
const TOAST_GAP = 52; // approximate toast height + gap

/** Show a transient toast above all windows. Returns a dismiss handle. */
export function toast(opts: ToastOpts): ToastHandle {
  const text = String(opts.text ?? "");
  const duration = typeof opts.durationMs === "number" && isFinite(opts.durationMs)
    ? opts.durationMs
    : 4000;

  const myOffset = stackOffset;
  stackOffset += TOAST_GAP;

  // Build the toast DOM via plain DOM (no JSX spec needed for a tiny host-only
  // element — this stays 100% host-realm, not an inert spec that would cross the
  // seam). Styled inline with emotion globalCss for consistent theming.
  // Values mirror v1 .cb-toast (css/cb-desktop-icon.css lines 135-151):
  // bg-window background, 1px accent border, 2 2 0 accent box-shadow, no radius.
  const toastClass = globalCss({
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "10px 14px",
    background: "var(--bg-window)",
    color: "rgb(var(--c-fg) / 0.95)",
    font: "14px 'VT323', monospace",
    border: "1px solid rgb(var(--c-accent) / 0.6)",
    boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  });

  const btnClass = globalCss({
    marginLeft: "auto",
    padding: "2px 8px",
    border: "1px solid rgb(var(--c-accent) / 0.6)",
    background: "transparent",
    color: "rgb(var(--c-accent) / 1)",
    font: "inherit",
    cursor: "var(--cursor-pointer)",
    "&:hover": {
      background: "rgb(var(--c-accent) / 0.1)",
    },
  });

  // Build the inner toast element host-side.
  const inner = document.createElement("div");
  inner.className = toastClass;

  const textNode = document.createElement("span");
  textNode.textContent = text;
  inner.appendChild(textNode);

  if (opts.action) {
    const actionLabel = String(opts.action.label ?? "");
    const actionCb = opts.action.onAction;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = actionLabel;
    btn.className = btnClass;
    btn.addEventListener("click", () => {
      // Call onAction with ZERO arguments — no click Event forwarded.
      try { actionCb(); } catch (err) {
        console.error("[overlay-engine] toast action threw", err);
      }
      dismiss();
    });
    inner.appendChild(btn);
  }

  // Wrap via mountInBody for consistent float-layer + dispose() plumbing.
  // Override position: the toast stacks bottom-center above the taskbar.
  const { el, dispose } = mountInBody({
    _pcui: "el" as const,
    tag: "div",
    style: {
      position: "fixed",
      bottom: (40 + myOffset) + "px",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: Z.modal,
      pointerEvents: "none",
    },
    attrs: {},
    children: [],
  });
  // Replace the realize()-produced content with our pre-built inner element.
  el.style.cssText += "position:fixed;";
  el.innerHTML = "";
  el.appendChild(inner);

  let dismissed = false;

  function dismiss(): void {
    if (dismissed) return;
    dismissed = true;
    stackOffset = Math.max(0, stackOffset - TOAST_GAP);
    dispose();
  }

  const timerId = setTimeout(dismiss, duration);

  return {
    dismiss(): void {
      clearTimeout(timerId);
      dismiss();
    },
  };
}
