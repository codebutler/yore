// surf/dom-host.js — DOM-side wiring for the Surf toolkit view. The view
// hands elements over as opaque hostEl handles; this module (plain .js —
// outside the no-DOM gate) owns the iframe src/srcdoc juggling, the sidebar
// splitter, cb-sidebar's imperative `.value` setter, and the classic
// "self-cleaning while connected" subscription guard.

import { wireSplitter } from "../../splitter.js";
import { wireIframeNav } from "../../net-web/iframe-nav.js";

// srcdoc content gets allow-same-origin (but NOT allow-scripts) so the page
// can't run JS yet we can still read its DOM to intercept in-page link
// clicks and route them through our own navigation.
const SRCDOC_SANDBOX = "allow-same-origin allow-forms";
const ASSET_SANDBOX = "";

/** @param {any} frameEl @param {string} url */
export function setFrameSrc(frameEl, url) {
  const frame = /** @type {HTMLIFrameElement} */ (frameEl);
  frame.setAttribute("sandbox", ASSET_SANDBOX);
  frame.removeAttribute("srcdoc");
  frame.src = url;
}

/** @param {any} frameEl @param {string} html */
export function setFrameDoc(frameEl, html) {
  const frame = /** @type {HTMLIFrameElement} */ (frameEl);
  frame.setAttribute("sandbox", SRCDOC_SANDBOX);
  frame.removeAttribute("src");
  frame.srcdoc = html;
}

/**
 * Route in-page navigation through Surf (link clicks, POST/GET forms).
 * @param {any} frameEl
 * @param {Parameters<typeof wireIframeNav>[1]} handlers
 */
export function wireFrame(frameEl, handlers) {
  wireIframeNav(/** @type {HTMLIFrameElement} */ (frameEl), handlers);
}

/** Resizable sidebar (persisted px width, shared across windows).
 *  @param {any} splitterEl @param {any} sidebarEl */
export function wireSidebarSplitter(splitterEl, sidebarEl) {
  const sidebar = /** @type {HTMLElement} */ (sidebarEl);
  wireSplitter(/** @type {HTMLElement} */ (splitterEl), {
    axis: "x",
    getSize: () => sidebar.getBoundingClientRect().width,
    setSize: (px) => {
      sidebar.style.flex = `0 0 ${px}px`;
      sidebar.style.width = px + "px";
    },
    min: 120,
    max: 360,
    persistKey: "surf.sidebar.w",
  });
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
