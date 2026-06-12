// Tab strip primitive, shared across apps.
//
// Replaces the per-app pattern of "div with .x-tabs + .x-tab buttons +
// a `is-active` toggle". Light-DOM custom elements, same convention as
// cb-toolbar / cb-tool-button.
//
//   <cb-tabs>
//     <cb-tab value="processes" active>Processes</cb-tab>
//     <cb-tab value="performance">Performance</cb-tab>
//   </cb-tabs>
//
// Clicking a <cb-tab> (when not [disabled]) marks it [active], removes
// [active] from its siblings, and dispatches `tab-change` from the
// <cb-tabs> with detail { value, tab }. Programmatic .value = '...'
// updates the active state silently — no event — so callers can sync
// the strip with their own state without re-entrant loops.
//
// Variants:
//   <cb-tabs variant="subtle">   smaller, less chrome — for nested
//                                sub-tab strips inside another panel.
//
// Overflow behavior: the strip never wraps. When tabs don't fit, the
// container scrolls horizontally — same as a real OS tab control.
//
// Self-contained: renders a <slot> in its own shadow root and adopts its
// own stylesheet (cb-tabs.css), so it styles itself + its slotted cb-tab
// children via ::slotted() in any context, including an isolated app's
// shadow root. The cb-tab children stay in the host's light tree, so the
// click delegation + .value querySelector below work unchanged, and apps
// can still override per-tab via `cb-tabs.your-class cb-tab { … }`.

import { importCss } from "../css-import.js";

const sheet = await importCss(import.meta.url, "../../css/cb-tabs.css");

class CbTabs extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    const root = this.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    root.appendChild(document.createElement("slot"));
    if (!this.hasAttribute("role")) this.setAttribute("role", "tablist");
    this.addEventListener("click", (e) => {
      const tab = /** @type {HTMLElement} */ (e.target).closest("cb-tab");
      if (!tab || !this.contains(tab)) return;
      if (tab.hasAttribute("disabled")) return;
      const value = tab.getAttribute("value");
      this._activate(tab);
      this.dispatchEvent(
        new CustomEvent("tab-change", {
          detail: { value, tab },
          bubbles: true,
        }),
      );
    });
  }

  /** Active tab's `value` attribute, or null if none. */
  get value() {
    const t = this.querySelector("cb-tab[active]");
    return t ? t.getAttribute("value") : null;
  }
  /** Set the active tab by value. Does NOT fire `tab-change`. */
  set value(v) {
    const match = /** @type {HTMLElement | null} */ (
      this.querySelector(`cb-tab[value="${CSS.escape(String(v))}"]`)
    );
    if (match) this._activate(match);
  }

  _activate(tab) {
    for (const t of this.querySelectorAll("cb-tab")) {
      if (t === tab) t.setAttribute("active", "");
      else t.removeAttribute("active");
    }
  }
}
customElements.define("cb-tabs", CbTabs);

class CbTab extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    if (!this.hasAttribute("role")) this.setAttribute("role", "tab");
    if (!this.hasAttribute("tabindex") && !this.hasAttribute("disabled")) {
      this.setAttribute("tabindex", "0");
    }
    this.addEventListener("keydown", (e) => {
      if (this.hasAttribute("disabled")) return;
      if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
        e.preventDefault();
        this.click();
      }
    });
  }
}
customElements.define("cb-tab", CbTab);
