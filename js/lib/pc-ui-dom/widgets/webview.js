// Webview — the canonical "display foreign HTML content" primitive.
// Apps that render markdown, mail message bodies, in-world web pages,
// preview panes, etc. go through Webview, NOT through the layout-
// widget catalog. The boundary is: app UI is built from
// Box / VStack / Label / Button / etc.; user content (markdown
// rendered, peer-authored HTML, …) lives inside a Webview.
//
// On DOM, Webview renders as `<iframe sandbox>`. The sandbox defaults
// to the empty token-list — the strictest allowlist, no JS / forms /
// same-origin. Apps that need looser semantics pass `sandbox: "allow-…
// allow-…"`.
//
// On the canvas backend, Webview currently stubs to an empty box.
// Rasterizing HTML through a headless renderer is future work; until
// then, apps that lean on Webview are DOM-only — which is the right
// signal that they're displaying foreign content.

import { h } from "../renderer.js";

/**
 * @param {{
 *   src?: any, srcdoc?: any, sandbox?: any,
 *   className?: any, hidden?: any, ref?: any,
 *   [k: string]: any,
 * }} props
 */
export function Webview(props) {
  const { sandbox = "", ...rest } = props || {};
  return h("iframe", { ...rest, sandbox });
}
