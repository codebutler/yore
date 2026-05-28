// <cb-empty> — empty-state placeholder primitive.
//
//   <cb-empty>No messages.</cb-empty>
//
// Self-contained: renders a <slot> in its own shadow root and adopts its
// own stylesheet, so it carries its styling into any context — including an
// isolated app's shadow root — without the app having to import cb-empty
// CSS. Positioning is the parent's responsibility: apps that want an
// overlay (centered over a sibling) add `data-overlay` and make the parent
// positioned; inline uses just drop it in flow. Toggle visibility via the
// `hidden` attribute.

import { importCss } from "../css-import.js";

const sheet = await importCss(import.meta.url, "../../css/cb-empty.css");

class CbEmpty extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    const root = this.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    root.appendChild(document.createElement("slot"));
  }
}
customElements.define("cb-empty", CbEmpty);
