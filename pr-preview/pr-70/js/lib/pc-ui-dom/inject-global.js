// Document-level emotion instance for global CSS rules that can't live
// inside a per-window shadow root's emotion cache. Used by the Window
// widget to inject the chrome CSS that targets light-DOM elements
// (cb-window, cb-titlebar, cb-close, …) which sit OUTSIDE every app's
// shadow boundary.
//
// Apps don't touch this directly — only the widget layer does, at
// module-evaluation time, so the chrome rules land in the document head
// before any window mounts.

import { createInstance } from "emotion-css";

const globalInstance = createInstance({ key: "pcui-global", container: document.head });

/**
 * Inject a CSS string at document level (rules go into <head>).
 * Accepts a template-literal-style string with no interpolation; nested
 * selectors / @media / @keyframes all serialize verbatim.
 * @param {string} cssText
 */
export function injectGlobalCss(cssText) {
  globalInstance.injectGlobal(cssText);
}
