// Sidebar navigation primitive. Light-DOM custom elements, same
// convention as cb-tabs/cb-toolbar. Used for left-side category/folder/
// peer/buddy/room navigation panels.
//
//   <cb-sidebar>
//     <cb-sidebar-section header="Pixelarticons">
//       <cb-sidebar-item value="pixelarticons" active>v2</cb-sidebar-item>
//       <cb-sidebar-item value="pixelarticons-v1">v1</cb-sidebar-item>
//     </cb-sidebar-section>
//     <cb-sidebar-section header="Hackernoon">
//       <cb-sidebar-item value="hackernoon-regular">Regular</cb-sidebar-item>
//       <cb-sidebar-item value="hackernoon-solid">Solid</cb-sidebar-item>
//     </cb-sidebar-section>
//   </cb-sidebar>
//
// Clicking a <cb-sidebar-item> (when not [disabled]) marks it [active],
// removes [active] from its siblings, and dispatches `sidebar-change`
// from <cb-sidebar> with detail { value, item }. Programmatic
// `.value = '...'` updates silently — no event.
//
// Sections without a `header` attribute render their items without a
// label heading (use for the top-of-list "All" entry).

class CbSidebar extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    if (!this.hasAttribute("role")) this.setAttribute("role", "navigation");
    this.addEventListener("click", (e) => {
      const item = /** @type {HTMLElement} */ (e.target).closest("cb-sidebar-item");
      if (!item || !this.contains(item)) return;
      if (item.hasAttribute("disabled")) return;
      const value = item.getAttribute("value");
      this._activate(item);
      this.dispatchEvent(
        new CustomEvent("sidebar-change", {
          detail: { value, item },
          bubbles: true,
        }),
      );
    });
  }

  /** Active item's `value` attribute, or null if none. */
  get value() {
    const t = this.querySelector("cb-sidebar-item[active]");
    return t ? t.getAttribute("value") : null;
  }
  /** Set the active item by value. Does NOT fire `sidebar-change`. */
  set value(v) {
    const match = /** @type {HTMLElement | null} */ (
      this.querySelector(`cb-sidebar-item[value="${CSS.escape(String(v))}"]`)
    );
    if (match) this._activate(match);
  }

  _activate(item) {
    for (const t of this.querySelectorAll("cb-sidebar-item")) {
      if (t === item) t.setAttribute("active", "");
      else t.removeAttribute("active");
    }
  }
}
customElements.define("cb-sidebar", CbSidebar);

class CbSidebarSection extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    if (!this.hasAttribute("role")) this.setAttribute("role", "group");
  }
}
customElements.define("cb-sidebar-section", CbSidebarSection);

class CbSidebarItem extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;
    if (!this.hasAttribute("role")) this.setAttribute("role", "button");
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
customElements.define("cb-sidebar-item", CbSidebarItem);
