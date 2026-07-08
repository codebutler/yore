// cb-select — custom drop-in replacement for the native <select>.
//
// The native <select>'s popup is browser-owned chrome that doesn't
// match the desktop aesthetic. cb-select renders as a styled button
// and opens its options via the project's openMenu() so the popup
// matches the rest of the OS.
//
// Usage (declarative, light-DOM <option>s match native <select>):
//
//   <cb-select data-value="audio">
//     <option value="">All Types</option>
//     <option value="audio">Audio</option>
//     <option value="image">Image</option>
//   </cb-select>
//
// Usage (imperative — set .options before/after connect):
//
//   const sel = document.querySelector('cb-select');
//   sel.options = [
//     { value: '',      label: 'All Types' },
//     { value: 'audio', label: 'Audio' },
//   ];
//   sel.value = 'audio';
//
// Per-option styling: <option style="font-family: 'Courier New'"> in
// the declarative form, or `{ value, label, style }` imperatively. The
// style is applied to that option's label in the dropdown menu AND to
// the closed-state label when that option is the current value — so a
// font-family picker previews each font in its own typeface.
//
// A `trailingIcon` (px- class) on an option renders right-aligned in its
// menu row — e.g. the Speech panel stars the factory-default voice.
//
// Group headers: `{ header: 'Section' }` entries render as openMenu
// header rows between options (declaratively, an <optgroup label="…">
// wrapper contributes a header before its <option> children). Headers
// are display-only — not selectable, never a value.
//
// API:
//   .value          — current value (getter/setter)
//   .options        — current option list (getter/setter)
//   change event    — fires when the user picks a different value;
//                     event.detail.value is the new value
//
// Mirrors enough of HTMLSelectElement that listeners can either read
// .value or event.detail.value.

import { openMenu, closeAllMenus } from "../menu.js";

class CbSelect extends HTMLElement {
  /** @type {Array<{value: string, label: string, style?: string, trailingIcon?: string} | {header: string}>} */
  _options = [];
  _value = "";
  _connected = false;

  connectedCallback() {
    if (this._connected) return;
    this._connected = true;
    if (this._options.length === 0) this._readLightDom();
    this._render();
    this.setAttribute("role", "button");
    this.setAttribute("tabindex", "0");
    this.addEventListener("click", () => this._open());
    this.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this._open();
      }
    });
  }

  // Read <option> children from light DOM (matches native <select> markup;
  // <optgroup label="…"> contributes a header row before its options).
  _readLightDom() {
    const opts = [];
    let initialValue = null;
    const readOption = (child) => {
      const value = child.getAttribute("value") ?? child.textContent.trim();
      const label = child.textContent.trim();
      const style = child.getAttribute("style") || undefined;
      opts.push({ value, label, style });
      if (child.hasAttribute("selected") && initialValue == null) initialValue = value;
    };
    for (const child of this.children) {
      if (child.tagName === "OPTGROUP") {
        opts.push({ header: child.getAttribute("label") || "" });
        for (const opt of child.children) if (opt.tagName === "OPTION") readOption(opt);
      } else if (child.tagName === "OPTION") readOption(child);
    }
    this._options = opts;
    // Hide the <option> light-DOM children — they're metadata only.
    this.dataset.cbSelect = "1";
    // dataset-value wins over <option selected>, falls back to first.
    const ds = this.dataset.value;
    this._value =
      ds != null && this._selectable().some((o) => o.value === ds)
        ? ds
        : (initialValue ?? this._selectable()[0]?.value ?? "");
  }

  // Just the value rows — headers are display-only.
  _selectable() {
    return /** @type {Array<{value: string, label: string, style?: string}>} */ (
      this._options.filter((o) => !("header" in o))
    );
  }

  _render() {
    // Pluck the display label out — leave the <option>s in light DOM as
    // metadata (a hidden CSS rule keeps them invisible). Don't clobber
    // them so .options getter can re-read if needed.
    const current = this._selectable().find((o) => o.value === this._value);
    const labelText = current?.label ?? "";
    let label = this.querySelector(":scope > .cb-select-label");
    if (!label) {
      label = document.createElement("span");
      label.className = "cb-select-label";
      this.appendChild(label);
    }
    label.textContent = labelText;
    // Mirror the option's per-item style onto the closed-state label so
    // (e.g.) the font-family picker shows the chosen font name in its
    // own typeface even when the menu is shut.
    if (current?.style) label.setAttribute("style", current.style);
    else label.removeAttribute("style");
    this.dataset.value = this._value;
  }

  _open() {
    if (this.hasAttribute("disabled")) return;
    if (this.getAttribute("aria-expanded") === "true") {
      closeAllMenus();
      return;
    }
    if (!this._selectable().length) return;
    const r = this.getBoundingClientRect();
    this.setAttribute("aria-expanded", "true");
    openMenu({
      x: r.left,
      y: r.bottom,
      items: this._options.map((o) =>
        "header" in o
          ? { header: o.header }
          : {
              label: o.label,
              labelStyle: o.style,
              trailingIcon: o.trailingIcon,
              current: o.value === this._value,
              action: () => this._select(o.value),
            },
      ),
      onClose: () => this.removeAttribute("aria-expanded"),
    });
  }

  _select(value) {
    if (value === this._value) return;
    this._value = value;
    this._render();
    this.dispatchEvent(
      new CustomEvent("change", {
        detail: { value },
        bubbles: true,
      }),
    );
  }

  get value() {
    return this._value;
  }
  set value(v) {
    if (v === this._value) return;
    this._value = v ?? "";
    if (this._connected) this._render();
  }

  // Match HTMLSelectElement.disabled so loops that iterate form controls
  // and do `el.disabled = true` still work.
  get disabled() {
    return this.hasAttribute("disabled");
  }
  set disabled(v) {
    this.toggleAttribute("disabled", !!v);
  }

  get options() {
    return this._options.slice();
  }
  set options(opts) {
    this._options = Array.isArray(opts)
      ? opts.map((o) =>
          "header" in o && o.header != null
            ? { header: String(o.header) }
            : {
                value: ("value" in o && o.value) || "",
                label: ("label" in o && o.label) || "",
                style: "style" in o ? o.style : undefined,
                trailingIcon: "trailingIcon" in o ? o.trailingIcon : undefined,
              },
        )
      : [];
    const selectable = this._selectable();
    if (selectable.length && !selectable.some((o) => o.value === this._value)) {
      this._value = selectable[0].value;
    }
    if (this._connected) this._render();
  }
}

customElements.define("cb-select", CbSelect);
