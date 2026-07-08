// surf/dom-host.js — DOM-side wiring for the Surf toolkit view. The view
// hands elements over as opaque hostEl handles; this module (plain .js —
// outside the no-DOM gate) owns the link/form interception, the sidebar
// splitter, cb-sidebar's imperative `.value` setter, and the classic
// "self-cleaning while connected" subscription guard. The iframe's own
// src/srcdoc/sandbox juggling is the toolkit's ContentFrame widget (see
// view.ts, which owns the SRCDOC_SANDBOX/ASSET_SANDBOX constants).

import { wireIframeNav } from "../../net-web/iframe-nav.js";

/**
 * Route in-page navigation through Surf (link clicks, POST/GET forms).
 * @param {any} frameEl
 * @param {Parameters<typeof wireIframeNav>[1]} handlers
 */
export function wireFrame(frameEl, handlers) {
  wireIframeNav(/** @type {HTMLIFrameElement} */ (frameEl), handlers);
}

/** cb-sidebar's imperative selection setter (the `value` property applies
 *  the active attribute silently). @param {any} railEl @param {string} value */
export function setSidebarValue(railEl, value) {
  /** @type {{ value: string }} */ (railEl).value = value;
}

/**
 * Subscribe to an external event source, auto-unsubscribing once the given
 * element has left the DOM (the classic per-window `win.isConnected` guard —
 * Surf is multi-instance, so a closed window must drop its net-web
 * subscriptions while sibling windows keep theirs).
 * @param {any} el
 * @param {(fn: (...args: any[]) => void) => () => void} subscribe
 * @param {(...args: any[]) => void} fn
 */
export function subscribeWhileConnected(el, subscribe, fn) {
  let wasConnected = false;
  const unsub = subscribe((...args) => {
    if (/** @type {Element} */ (el).isConnected) wasConnected = true;
    else if (wasConnected) {
      unsub();
      return;
    }
    fn(...args);
  });
}
