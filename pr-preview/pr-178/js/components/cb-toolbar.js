// Toolbar + popup-menu primitives, shared across apps.
//
// Replaces the per-app pattern of "div with .x-btn buttons + delegated
// click handler matching data-act". Apps describe their toolbar in
// markup and listen for a single semantic event.
//
// Elements:
//   <cb-toolbar>                   layout container; bubbles `toolbar-action`
//                                  when a child <cb-tool-button act="..."> is
//                                  clicked. Event detail: { act, button }.
//   <cb-tool-button act="snap">    real button (role=button, focusable,
//                                  Enter/Space activates). `icon` attribute
//                                  switches to the borderless icon variant.
//   <cb-menu-button>               toolbar button that owns a popup menu.
//                                  Manages aria-expanded, anchors the menu to
//                                  itself, toggles closed on a second click.
//                                  Items come from EITHER:
//                                    a) light-DOM <cb-menu-item> /
//                                       <cb-menu-separator> children — clicks
//                                       fire a `menu-action` event whose
//                                       detail.act mirrors the item's `act`
//                                       attribute, OR
//                                    b) an `.items` property (array OR
//                                       function returning an array) for
//                                       data-driven menus where items map to
//                                       a runtime list (cam filters, recent
//                                       files, etc.).
//                                  If both are present, `.items` wins.
//   <cb-menu-item act="..." indicator="radio|check" current disabled>
//   <cb-menu-separator>
//
// CSS hooks: cb-tool-button and cb-menu-button add the class `cb-toolbar-btn`
// on connect so existing base.css styling applies unchanged. Apps can still
// target a specific button via its own class (e.g. `cam-filter`).

import { openMenu, closeAllMenus } from "../menu.js";

// ── cb-toolbar ──────────────────────────────────────────────────────
// Was previously a plain Inert element in cb-window.js. We re-define it
// here to add click-delegation behavior. Defining twice would throw, so
// the registration here is the canonical one and cb-window.js no longer
// defines `cb-toolbar` itself.

class CbToolbar extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    this.addEventListener("click", (e) => {
      const btn = /** @type {HTMLElement} */ (e.target).closest("cb-tool-button");
      if (!btn || !this.contains(btn)) return;
      if (btn.hasAttribute("disabled")) return;
      const act = btn.getAttribute("act");
      if (act == null) return;
      this.dispatchEvent(
        new CustomEvent("toolbar-action", {
          detail: { act, button: btn },
          bubbles: true,
        }),
      );
    });
  }
}
customElements.define("cb-toolbar", CbToolbar);

// ── Shared button plumbing ──────────────────────────────────────────
// Both cb-tool-button and cb-menu-button are light-DOM custom elements
// that need to act like buttons. We don't extend HTMLButtonElement
// (customized built-ins aren't supported in Safari without a polyfill)
// — instead we add role/tabindex/keyboard handling ourselves.

function makeFocusableButton(host) {
  host.classList.add("cb-toolbar-btn");
  if (host.hasAttribute("icon")) host.classList.add("cb-toolbar-btn--icon");
  if (!host.hasAttribute("role")) host.setAttribute("role", "button");
  if (!host.hasAttribute("tabindex") && !host.hasAttribute("disabled")) {
    host.setAttribute("tabindex", "0");
  }
  host.addEventListener("keydown", (e) => {
    if (host.hasAttribute("disabled")) return;
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
      e.preventDefault();
      host.click();
    }
  });
}

// ── cb-tool-button ──────────────────────────────────────────────────

class CbToolButton extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    makeFocusableButton(this);
  }
}
customElements.define("cb-tool-button", CbToolButton);

// ── cb-menu-button + cb-menu-item + cb-menu-separator ───────────────

class CbMenuItem extends HTMLElement {}
class CbMenuSeparator extends HTMLElement {}
customElements.define("cb-menu-item", CbMenuItem);
customElements.define("cb-menu-separator", CbMenuSeparator);

class CbMenuButton extends HTMLElement {
  /** @type {any} */
  items;
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    this.classList.add("cb-menu-button");
    makeFocusableButton(this);
    this.addEventListener("click", (e) => this._onClick(e));
  }

  async _onClick(e) {
    if (this.hasAttribute("disabled")) return;
    // Don't open if the click originated inside the menu items (light-
    // DOM children are display:none anyway, but be defensive).
    if (e.target !== this && e.target.closest("cb-menu-item, cb-menu-separator")) return;
    if (this.getAttribute("aria-expanded") === "true") {
      closeAllMenus();
      return;
    }
    const items = await this._collectItems();
    if (!items || items.length === 0) return;
    const r = this.getBoundingClientRect();
    this.setAttribute("aria-expanded", "true");
    openMenu({
      x: r.left,
      y: r.bottom,
      items,
      className: undefined,
      onClose: () => this.removeAttribute("aria-expanded"),
    });
  }

  async _collectItems() {
    // Imperative escape hatch wins when set — apps using data-driven
    // lists (cam FILTERS, recent files, etc.) skip the declarative path.
    if (this.items) {
      return typeof this.items === "function" ? await this.items() : this.items;
    }
    // Declarative: pull light-DOM <cb-menu-item> / <cb-menu-separator>
    // children and translate them to the format menu.js expects.
    const children = [
      ...this.querySelectorAll(":scope > cb-menu-item, :scope > cb-menu-separator"),
    ];
    return children.map((child) => {
      if (child.tagName === "CB-MENU-SEPARATOR") return { separator: true };
      const act = child.getAttribute("act");
      const indicator = child.getAttribute("indicator") || undefined;
      return {
        label: child.textContent.trim(),
        indicator,
        current: child.hasAttribute("current"),
        disabled: child.hasAttribute("disabled"),
        action:
          act == null
            ? undefined
            : () => {
                this.dispatchEvent(
                  new CustomEvent("menu-action", {
                    detail: { act, item: child },
                    bubbles: true,
                  }),
                );
              },
      };
    });
  }
}
customElements.define("cb-menu-button", CbMenuButton);
