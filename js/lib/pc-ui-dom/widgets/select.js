// Select — pc-ui widget. Absorbed from the former <cb-select> custom
// element + the cb-select rules in css/base.css: the element tag
// survives so existing tag selectors keep matching, but the behavior +
// styling now live here.
//
// cb-select is the project's drop-in replacement for the native
// <select>. The native popup is browser-owned chrome that doesn't
// match the desktop aesthetic; cb-select renders as a styled button
// and opens its options via openMenu() so the popup matches the rest
// of the OS chrome.
//
// Public API:
//
//   Select({
//     value,                        // current value (string OR () => string reactive)
//     onChange,                     // (value: string) => void
//     options,                      // [{ value, label, style? }] OR ["a", "b"]
//     disabled,                     // boolean
//     variant?: "default" | "inline",  // default = standalone; inline = toolbar chip
//     size?: "sm" | "md",           // default = "md"
//     className, ariaLabel, name, ref,
//   })
//
// Two ways to populate options:
//   1. `options: [{ value, label, style? }]` (or array of strings) — set
//      via the imperative .options property on the cb-select host.
//   2. Light-DOM <option> children — slide/author.js + weave/index.js
//      build the element by hand (document.createElement("cb-select"))
//      and append <option>s; cb-select reads them on connect.
//
// Per-option `style` doubles as a font-preview hint: applied to the
// menu row AND to the closed-state label when that option is current.
// That's how the font-family picker shows each font in its own
// typeface.
//
// `cb-select` is registered as a custom element below so:
//   1. Apps that do `document.createElement("cb-select")` (slide/author,
//      weave) keep working without going through the Select widget —
//      the upgrade attaches the same behavior (click → openMenu, .value
//      getter/setter, .options getter/setter, change event).
//   2. Existing CSS rules + selectors that target `cb-select` keep
//      matching (the styling is injected globally below).
//
// CSS — the cb-select chrome rules (formerly in css/base.css) are
// injected globally at module-load via emotion's injectGlobal. The
// selectors are unchanged so existing app-side rules (.write-toolbar
// cb-select, etc.) still match.

import { createEffect } from "solid-js";
import { h } from "../renderer.js";
import { injectGlobalCss } from "../inject-global.js";
import { openMenu, closeAllMenus } from "../../../menu.js";

// ── Global cb-select CSS (absorbed from css/base.css lines 139-179) ─

const SELECT_CSS = `
/* cb-select — custom drop-in for <select>. Styled to match the native
   select; opens via openMenu so the popup matches the rest of the OS
   chrome. See js/lib/pc-ui-dom/widgets/select.js. */
cb-select {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 4px 22px 4px 6px;
  position: relative;
  cursor: var(--cursor-pointer);
  display: inline-block;
  box-sizing: border-box;
  user-select: none;
  line-height: 18px;
}
/* Light-DOM <option>s are metadata only — the element reads them once. */
cb-select > option { display: none; }
cb-select::after {
  content: '';
  position: absolute;
  right: 3px;
  top: 50%;
  width: 14px;
  height: 14px;
  margin-top: -7px;
  background: currentColor;
  mask: url(img/icons/pixelarticons/chevron-down-2.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pixelarticons/chevron-down-2.svg) center/contain no-repeat;
  opacity: 0.55;
  pointer-events: none;
}
cb-select:hover { background: rgb(var(--c-accent) / 0.05); }
cb-select:focus,
cb-select[aria-expanded="true"] {
  outline: 1px solid rgb(var(--c-accent) / 0.6);
  outline-offset: -1px;
}
cb-select[disabled] { opacity: 0.55; cursor: var(--cursor-not-allowed); }

/* Variant: inline (toolbar chip) — slightly tighter to fit alongside
   <cb-tool-button>s without breaking the toolbar row height. */
cb-select[data-variant="inline"] {
  font-size: 13px;
  padding: 2px 20px 2px 6px;
  line-height: 16px;
}

/* Size: sm — compact form fields (settings rows, dense pickers). */
cb-select[data-size="sm"] {
  font-size: 13px;
  padding: 2px 18px 2px 4px;
  line-height: 14px;
}
`;

// Inject into <head> so cb-select elements that live in light DOM
// (the menu-row labelStyle preview, or any cb-select dropped directly
// into document.body) pick up the chrome.
injectGlobalCss(SELECT_CSS);

// Also expose as a constructable CSSStyleSheet so the shared base-sheet
// bundle (`app-styles.js`) can adopt the same rules into every app's
// shadow root — most cb-selects live inside a shadow root (toolbar
// dropdowns, form pickers) where document-level CSS doesn't reach.
// Built lazily so we don't pay the parse cost in headless `bun test`
// environments where CSSStyleSheet isn't always available.
let _selectSheet = null;
export function selectSheet() {
  if (_selectSheet) return _selectSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(SELECT_CSS);
  } catch {
    sheet.replace(SELECT_CSS).catch(() => {});
  }
  _selectSheet = sheet;
  return _selectSheet;
}

// ── Custom element registration ─────────────────────────────────────
// cb-select stays a registered custom element so consumers that build
// the element imperatively (document.createElement("cb-select") in
// slide/author.js + weave/index.js) keep getting the upgrade behavior.
// The chrome rules above target `cb-select` directly, and the click
// handler / openMenu plumbing lives here.

class CbSelect extends HTMLElement {
  /** @type {Array<{value: string, label: string, style?: string}>} */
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

  // Read <option> children from light DOM (matches native <select> markup).
  _readLightDom() {
    const opts = [];
    let initialValue = null;
    for (const child of this.children) {
      if (child.tagName !== "OPTION") continue;
      const value = child.getAttribute("value") ?? child.textContent.trim();
      const label = child.textContent.trim();
      const style = child.getAttribute("style") || undefined;
      opts.push({ value, label, style });
      if (child.hasAttribute("selected") && initialValue == null) initialValue = value;
    }
    this._options = opts;
    // Hide the <option> light-DOM children — they're metadata only.
    this.dataset.cbSelect = "1";
    // dataset-value wins over <option selected>, falls back to first.
    const ds = this.dataset.value;
    this._value =
      ds != null && opts.some((o) => o.value === ds) ? ds : (initialValue ?? opts[0]?.value ?? "");
  }

  _render() {
    // Pluck the display label out — leave the <option>s in light DOM as
    // metadata (a hidden CSS rule keeps them invisible). Don't clobber
    // them so .options getter can re-read if needed.
    const current = this._options.find((o) => o.value === this._value);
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
    if (!this._options.length) return;
    const r = this.getBoundingClientRect();
    this.setAttribute("aria-expanded", "true");
    openMenu({
      x: r.left,
      y: r.bottom,
      items: this._options.map((o) => ({
        label: o.label,
        labelStyle: o.style,
        current: o.value === this._value,
        action: () => this._select(o.value),
      })),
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
      ? opts.map((o) => ({ value: o.value ?? "", label: o.label ?? "", style: o.style }))
      : [];
    if (this._options.length && !this._options.some((o) => o.value === this._value)) {
      this._value = this._options[0].value;
    }
    if (this._connected) this._render();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("cb-select")) {
  customElements.define("cb-select", CbSelect);
}

// ── Select widget ────────────────────────────────────────────────────

/** @param {any} props */
export function Select(props) {
  const {
    value,
    onChange,
    options,
    disabled,
    variant,
    size,
    className,
    ariaLabel,
    name,
    ref,
  } = props;
  const initialValue = typeof value === "function" ? value() : value;
  const reactiveValue = typeof value === "function";
  const normalize = (o) =>
    typeof o === "string" || typeof o === "number" ? { value: o, label: String(o) } : o;
  /** @type {any[] | undefined} */
  const items = options ? options.map(normalize) : undefined;

  return h("cb-select", {
    class: className,
    "aria-label": ariaLabel,
    "data-variant": variant && variant !== "default" ? variant : undefined,
    "data-size": size && size !== "md" ? size : undefined,
    name,
    disabled,
    ref: (el) => {
      // cb-select takes options via direct .options assignment, not
      // setAttribute; same for .value.
      if (items) /** @type {any} */ (el).options = items;
      if (initialValue != null) /** @type {any} */ (el).value = initialValue;
      el.addEventListener("change", (e) => {
        onChange?.(/** @type {any} */ (e).detail.value);
      });
      if (reactiveValue) {
        // Re-apply when the reactive value changes externally. h()
        // doesn't auto-wrap functions in `value` for non-IDL custom
        // elements, so do it ourselves.
        createEffect(() => {
          const next = /** @type {() => any} */ (value)();
          if (/** @type {any} */ (el).value !== next) {
            /** @type {any} */ (el).value = next;
          }
        });
      }
      if (typeof ref === "function") ref(el);
    },
  });
}
