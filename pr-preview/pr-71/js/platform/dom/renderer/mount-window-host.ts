// Mount a widget spec into a fresh body-level shadow host — the shared window
// backend primitive every floating/positioned window is built on (an app window,
// a dialog, a menu). It performs the five DOM steps a window mount always needs:
//   createElement(div) → body.appendChild → attachShadow → adoptResetSheet →
//   makeEmotionInstance → mountWidget
// and hands back an opaque handle (focusWithin + dispose) — the host div + shadow
// root stay closed over here and NEVER cross out. Callers own positioning/z/
// measure/dismiss (window capabilities + the spec's own event handlers) — this
// primitive holds no opinion about any of that.
//
// HOST realm (DOM allowed). The spec is produced by `specThunk` so the build runs
// inside the mount's reactive owner (mountWidget's ErrorBoundary), exactly as the
// app-launch and dialog paths require.
import { mountWidget } from "./renderer.ts";
import { makeEmotionInstance } from "./emotion-css.ts";
import { adoptResetSheet } from "./base-sheets.ts";
import type { WindowHostHandle } from "/js/platform/contract/renderer.ts";

export type { WindowHostHandle };

/**
 * Create a body-level shadow host and mount `specThunk`'s widget tree into it.
 * Resolves once the reset sheet is adopted and the tree is mounted; `dispose`
 * tears down the Solid mount AND removes the host div. `focusWithin` focuses (and
 * optionally selects) the first element matching a CSS selector inside the
 * shadow — the shadow stays closed over HERE; it never crosses out.
 */
export async function mountWindowHost(specThunk: () => unknown): Promise<WindowHostHandle> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });
  // Adopt the ONE global selector-based sheet (reset.css) — box-sizing, UA
  // margins, form-control font/color inheritance. Everything else is emotion
  // style:{} on the widget; tokens/cursors/font inherit via :root.
  await adoptResetSheet(shadow);
  const css = makeEmotionInstance(shadow);
  const disposeMount = mountWidget(specThunk, shadow, css);
  return {
    focusWithin: (selector, opts): boolean => {
      const el = shadow.querySelector(selector);
      if (!(el instanceof HTMLElement)) return false;
      el.focus();
      if (opts?.select && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.select();
      return true;
    },
    dispose: (): void => {
      disposeMount();
      if (host.parentNode) host.parentNode.removeChild(host);
    },
  };
}
