// <cb-share-status> — collaborative-session status indicator for the
// statusbar. Renders a people glyph + a short state label so every
// shareable app (Text, Paint, …) shows session state the same way.
//
//   const st = win.querySelector('cb-share-status');
//   st.set({ role: 'host', state: 'connected', memberCount: 3 });
//   st.clear(); // hide when not sharing
//
// Labels (the "· N here" count is shown only once someone else has joined,
// i.e. memberCount > 1):
//   host                → "Collab" / "Collab · N here"
//   peer + connecting   → "Connecting…"
//   peer + connected    → "hosted by X ✓" / "hosted by X ✓ · N here"
//   peer + disconnected → "Disconnected"
//
// Driven entirely by set()/clear() — no attributes to wire by hand.
// State emphasis (dim while connecting, prominent when disconnected)
// lives in css/cb-share-status.css via the data-state attribute. The chip
// is right-aligned and clickable; the owning app attaches the click
// handler (it opens the share-info dialog).

import { importCss } from "../css-import.js";
import { iconsSheet } from "../base-sheet.js";

// Own styling + the glyph sheet, both adopted into the shadow root. icons
// (js/base-sheet.js) is needed because the handshake indicator is a
// mask-based .px-icon whose rule wouldn't otherwise cross into the shadow.
const sheets = await Promise.all([
  iconsSheet(),
  importCss(import.meta.url, "../../css/cb-share-status.css"),
]);

class CbShareStatus extends HTMLElement {
  _build() {
    if (this._glyph) return;
    this.hidden = true;
    const root = this.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = sheets;
    this._glyph = document.createElement("span");
    this._glyph.className = "px-icon px-handshake";
    this._glyph.setAttribute("aria-hidden", "true");
    this._label = document.createElement("span");
    this._label.className = "cb-share-status-label";
    root.append(this._glyph, this._label);
  }

  connectedCallback() {
    this._build();
  }

  /** @param {{ role?: 'host'|'peer', state?: string, memberCount?: number, hostName?: string }} opts */
  set(opts = {}) {
    this._build();
    const { role = "host", state = "connected", memberCount = 1, hostName = "" } = opts;
    // Only surface a count once someone else is actually here.
    const here = memberCount > 1 ? ` · ${memberCount} here` : "";
    let text;
    if (role === "host") text = `Collab${here}`;
    else if (state === "connecting") text = "Connecting…";
    else if (state === "connected")
      text = (hostName ? `hosted by ${hostName} ✓` : "Connected") + here;
    else text = "Disconnected";
    this._label.textContent = text;
    this.dataset.state = role === "host" ? "hosting" : state;
    this.hidden = false;
  }

  clear() {
    this.hidden = true;
    this.removeAttribute("data-state");
  }
}

customElements.define("cb-share-status", CbShareStatus);
