// createSelect — factory for a <cb-select>-shaped select-dropdown control.
//
// The native <select>'s popup is browser-owned chrome that doesn't
// match the desktop aesthetic. createSelect() builds a plain (unregistered)
// <cb-select> element that renders as a styled button and opens its options
// via the project's openMenu() so the popup matches the rest of the OS.
//
// Usage:
//
//   const sel = createSelect({
//     options: [
//       { value: '',      label: 'All Types' },
//       { value: 'audio', label: 'Audio' },
//     ],
//     value: 'audio',
//   });
//   sel.addEventListener('change', (e) => console.log(e.detail.value));
//   container.appendChild(sel);
//
// Per-option styling: `{ value, label, style }` — the style is applied to
// that option's label in the dropdown menu AND to the closed-state label
// when that option is the current value — so a font-family picker previews
// each font in its own typeface.
//
// A `trailingIcon` (px- class) on an option renders right-aligned in its
// menu row — e.g. the Speech panel stars the factory-default voice.
//
// Group headers: `{ header: 'Section' }` entries render as openMenu
// header rows between options. Headers are display-only — not selectable,
// never a value.
//
// API (on the returned element):
//   .value          — current value (getter/setter)
//   .options        — current option list (getter/setter)
//   .disabled       — mirrors HTMLSelectElement.disabled
//   change event    — fires when the user picks a different value;
//                     event.detail.value is the new value
//
// The element carries no registered class — it's a plain HTMLElement with
// the "cb-select" tag so every CSS rule keyed on that tag (js/base-sheet.js,
// per-app `cb-select { … }` overrides) keeps matching unchanged.

// Dynamic import: this module is statically imported by js/boot-session.js
// (part of main.js's pre-swControlled boot graph — the Log On panel uses a
// cb-select), so a static import of the .ts engine would break the first
// uncontrolled page load — see main.js's `swControlled` comment. Loaded on
// first open/click (always a user gesture, always well after boot).
let menuModPromise = null;
function loadMenuMod() {
  return (menuModPromise ??= import("../../sdk/gui/menu.ts"));
}

/** @typedef {{ value: string, label: string, style?: string, trailingIcon?: string } | { header: string }} SelectEntry */
/** @typedef {HTMLElement & { options: SelectEntry[], value: string, disabled: boolean }} CbSelectEl */

/**
 * @param {{ options?: SelectEntry[], value?: string }} [opts]
 * @returns {CbSelectEl}
 */
export function createSelect({ options = [], value }: { options?: SelectEntry[]; value?: string; } = {}): CbSelectEl {
  const el = (document.createElement("cb-select") as CbSelectEl);

  /** @type {SelectEntry[]} */
  let _options: SelectEntry[] = [];
  let _value = "";

  // Just the value rows — headers are display-only.
  const selectable = () =>
    (
      _options.filter((o) => !("header" in o)) as Array<{value: string, label: string, style?: string, trailingIcon?: string}>);

  const render = () => {
    const current = selectable().find((o) => o.value === _value);
    const labelText = current?.label ?? "";
    let label = el.querySelector(":scope > .cb-select-label");
    if (!label) {
      label = document.createElement("span");
      label.className = "cb-select-label";
      el.appendChild(label);
    }
    label.textContent = labelText;
    // Mirror the option's per-item style onto the closed-state label so
    // (e.g.) the font-family picker shows the chosen font name in its
    // own typeface even when the menu is shut.
    if (current?.style) label.setAttribute("style", current.style);
    else label.removeAttribute("style");
    el.dataset.value = _value;
  };

  const select = (v: string) => {
    if (v === _value) return;
    _value = v;
    render();
    el.dispatchEvent(new CustomEvent("change", { detail: { value: v }, bubbles: true }));
  };

  const open = async () => {
    if (el.hasAttribute("disabled")) return;
    const { openMenu, closeAllMenus } = await loadMenuMod();
    if (el.getAttribute("aria-expanded") === "true") {
      closeAllMenus();
      return;
    }
    if (!selectable().length) return;
    const r = el.getBoundingClientRect();
    el.setAttribute("aria-expanded", "true");
    openMenu({
      x: r.left,
      y: r.bottom,
      items: _options.map((o) =>
        "header" in o
          ? { header: o.header }
          : {
              label: o.label,
              labelStyle: o.style,
              trailingIcon: o.trailingIcon,
              current: o.value === _value,
              action: () => select(o.value),
            },
      ),
      onClose: () => el.removeAttribute("aria-expanded"),
    });
  };

  el.setAttribute("role", "button");
  el.setAttribute("tabindex", "0");
  el.addEventListener("click", () => open());
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });

  Object.defineProperties(el, {
    value: {
      get: () => _value,
      set: (v) => {
        const nv = v ?? "";
        if (nv === _value) return;
        _value = nv;
        render();
      },
    },
    options: {
      get: () => _options.slice(),
      set: (opts) => {
        _options = Array.isArray(opts)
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
        const sel = selectable();
        if (sel.length && !sel.some((o) => o.value === _value)) {
          _value = sel[0].value;
        }
        render();
      },
    },
    // Match HTMLSelectElement.disabled so loops that iterate form controls
    // and do `el.disabled = true` still work.
    disabled: {
      get: () => el.hasAttribute("disabled"),
      set: (v) => el.toggleAttribute("disabled", !!v),
    },
  });

  el.options = options;
  if (value !== undefined) el.value = value;
  else render();

  return el;
}
