// Webview — the universal "browser region" primitive (see plan).
//
// On the DOM backend a Webview is a div; the mount callback receives
// that div and the app does whatever DOM it wants inside. On a future
// non-DOM backend (native, canvas-with-overlay, etc.) the same Webview
// allocates a real platform browser embed and still hands the mount
// callback a DOM element — the platform browser engine provides it
// inside the embed.
//
// Apps that need iframes, HTML rendering, MediaStream, or arbitrary
// browser features use Webview for that region; the rest of their UI
// stays in pc-ui widgets and remains portable across backends.

import { onCleanup } from "../../../../vendor/solid/solid.mjs";
import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "./style.css"));

export const Webview = defineWidget((p) => {
  let cleanup;
  return h("div", {
    class: () => classNameFor(p, "pcui-webview"),
    style: () => styleStr(p),
    ref: (el) => {
      if (p.src) {
        const iframe = document.createElement("iframe");
        iframe.src = p.src;
        iframe.style.cssText = "width:100%;height:100%;border:0;";
        el.appendChild(iframe);
      } else if (p.html) {
        el.innerHTML = p.html;
      } else if (typeof p.mount === "function") {
        const result = p.mount(el);
        if (typeof result === "function") cleanup = result;
      }
      onCleanup(() => {
        if (cleanup) cleanup();
        while (el.firstChild) el.removeChild(el.firstChild);
      });
    },
  });
});
