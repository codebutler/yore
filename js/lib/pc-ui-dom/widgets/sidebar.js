// Sidebar / SidebarSection / SidebarItem — pc-ui widgets that absorb the
// former <cb-sidebar> / <cb-sidebar-section> / <cb-sidebar-item> custom
// elements + css/cb-sidebar.css into a single Box-based family.
//
// Used by Glyphs (icon-set rail) and Surf (server-discovery rail); designed
// to host Calendar categories, Mail folders, Filer places, and Buddies
// rosters in later refactors.
//
// Public surface:
//
//   Sidebar({
//     sections?: array | () => array,
//     value?: string | () => string,
//     onChange?: (value: string) => void,
//     variant?: "default" | "compact",   // compact hides section headers
//     density?: "default" | "tight",     // tight reduces item vertical padding
//     hidden?: bool | () => bool,
//     className?: string,
//     ariaLabel?: string,
//     ref?: (el) => void,
//   }, ...children)
//
//   SidebarSection({ header, hidden, ref, className, style }, ...children)
//   SidebarItem({ value, active, disabled, hidden, ref, className, style }, ...children)
//
// Two shapes — pass `sections: [{ header, items: [{ value, label, count?,
// disabled? }] }]` for the declarative path (widget builds the rail), or
// pass SidebarSection/SidebarItem children directly for full imperative
// control.
//
// Click behavior — clicking a SidebarItem (when not disabled) marks it
// active, clears the previous active sibling, fires `onChange(value)`,
// AND dispatches a `sidebar-change` CustomEvent (detail: { value, item })
// from the sidebar root so legacy listeners still hear it.
//
// Imperative `.value` getter/setter — the sidebar element exposes `value`
// as a property: get returns the active item's `data-value`, set
// activates a matching item silently (no event). Preserves the legacy
// contract that glyphs / surf rely on for syncing the rail with external
// state changes.
//
// Styling — all CSS lives here, injected globally via emotion at module
// load AND exposed as a constructable sheet (`sidebarSheet()`) the
// app-styles bundle adopts into every app shadow root. Selectors are
// data-attribute–based (`[data-pcui-sidebar-item]`, etc.) rather than
// the former custom-element tag names; apps that target their per-app
// classes (`.glyphs-sidebar-count`, `.browser-sidebar`) keep working
// unchanged. App rules that targeted the raw cb-sidebar* tag names
// (only `.browser-sidebar cb-sidebar-item { ... }` in surf today) are
// migrated to the data-attribute selector as part of this refactor.

import { injectGlobalCss } from "../inject-global.js";
import { Box } from "../../pc-ui/primitives.js";

// ── Marker attributes ────────────────────────────────────────────────
// All selectors below key off these data attributes. Rendered elements
// are plain <div>s — the former custom-element tags are gone.
const ROOT_ATTR = "data-pcui-sidebar";
const SECTION_ATTR = "data-pcui-sidebar-section";
const ITEM_ATTR = "data-pcui-sidebar-item";

// ── Global chrome CSS ───────────────────────────────────────────────
// Direct port of css/cb-sidebar.css. The former `:host(cb-sidebar)` etc.
// are rewritten as `[data-pcui-sidebar]`; the rail / section / item
// nesting (sidebar > section > item) is reproduced via descendant
// selectors keyed by the marker attributes.

const SIDEBAR_CSS = `
[${ROOT_ATTR}] {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  padding: 6px 0;
  background: rgb(var(--c-accent) / 0.03);
  border-right: 1px solid rgb(var(--c-accent) / 0.3);
  user-select: none;
  flex: 0 0 auto;
  min-width: 0;
}

[${SECTION_ATTR}] {
  display: flex;
  flex-direction: column;
}
[${SECTION_ATTR}][data-header]::before {
  content: attr(data-header);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.55);
  padding: 8px 12px 2px;
}
/* Compact variant — hide section headers (e.g. filer narrow mode). */
[${ROOT_ATTR}][data-variant="compact"] [${SECTION_ATTR}][data-header]::before {
  display: none;
}

[${ITEM_ATTR}] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 12px;
  cursor: var(--cursor-pointer);
  color: rgb(var(--c-fg) / 0.85);
  font-size: 13px;
  outline: none;
}
/* Tight density — high item counts (e.g. dense mail folder lists). */
[${ROOT_ATTR}][data-density="tight"] [${ITEM_ATTR}] {
  padding-top: 1px;
  padding-bottom: 1px;
}
[${ITEM_ATTR}]:hover { background: rgb(var(--c-accent) / 0.08); }
[${ITEM_ATTR}]:focus-visible {
  outline: 1px dotted rgb(var(--c-accent) / 0.85);
  outline-offset: -3px;
}
[${ITEM_ATTR}][data-active] {
  background: rgb(var(--c-accent) / 0.22);
  color: rgb(var(--c-fg));
  font-weight: 600;
}
[${ITEM_ATTR}][data-disabled] {
  opacity: 0.4;
  pointer-events: none;
}
`;

injectGlobalCss(SIDEBAR_CSS);

// Constructable stylesheet for the shared base-sheet bundle to adopt
// into every app shadow root. Built lazily so headless `bun test`
// environments (no `CSSStyleSheet`) can still import the module.
let _sidebarSheet = null;
export function sidebarSheet() {
  if (_sidebarSheet) return _sidebarSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(SIDEBAR_CSS);
  } catch {
    sheet.replace(SIDEBAR_CSS).catch(() => {});
  }
  _sidebarSheet = sheet;
  return _sidebarSheet;
}

// ── Item / Section widgets ───────────────────────────────────────────

/**
 * @param {{
 *   value?: string,
 *   active?: boolean,
 *   disabled?: boolean,
 *   hidden?: any,
 *   ref?: (el: HTMLElement) => void,
 *   className?: string,
 *   style?: Record<string, any>,
 *   ariaLabel?: string,
 * }} props
 */
export function SidebarItem(props, ...children) {
  const { value, active, disabled, hidden, ref, className, style, ariaLabel } = props || {};
  const passthroughs = {
    [ITEM_ATTR]: "",
    role: "button",
    tabIndex: disabled ? -1 : 0,
    hidden,
    "aria-label": ariaLabel,
  };
  if (value != null) passthroughs["data-value"] = String(value);
  if (active) passthroughs["data-active"] = "";
  if (disabled) passthroughs["data-disabled"] = "";
  passthroughs.ref = (el) => {
    // Keyboard activation — Enter / Space click the item, matching the
    // former cb-sidebar-item behavior.
    if (!el._pcuiSidebarItemKeyInit) {
      el._pcuiSidebarItemKeyInit = true;
      el.addEventListener("keydown", (e) => {
        if (el.hasAttribute("data-disabled")) return;
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
          e.preventDefault();
          el.click();
        }
      });
    }
    if (typeof ref === "function") ref(el);
  };
  return Box(
    {
      ...passthroughs,
      style: { className, ...(style || null) },
    },
    ...children,
  );
}

/**
 * @param {{
 *   header?: string,
 *   hidden?: any,
 *   ref?: (el: HTMLElement) => void,
 *   className?: string,
 *   style?: Record<string, any>,
 * }} props
 */
export function SidebarSection(props, ...children) {
  const { header, hidden, ref, className, style } = props || {};
  const passthroughs = {
    [SECTION_ATTR]: "",
    role: "group",
    hidden,
    ref,
  };
  if (header) passthroughs["data-header"] = String(header);
  return Box(
    {
      ...passthroughs,
      style: { className, ...(style || null) },
    },
    ...children,
  );
}

// ── Sidebar widget ───────────────────────────────────────────────────

/**
 * @param {{
 *   sections?: any[] | (() => any[]),
 *   value?: string | (() => string | null | undefined),
 *   onChange?: (value: string) => void,
 *   variant?: "default" | "compact",
 *   density?: "default" | "tight",
 *   hidden?: any,
 *   className?: string,
 *   ariaLabel?: string,
 *   ref?: (el: HTMLElement) => void,
 *   style?: Record<string, any>,
 * }} props
 */
export function Sidebar(props, ...children) {
  const {
    sections,
    value,
    onChange,
    variant,
    density,
    hidden,
    className,
    ariaLabel,
    ref,
    style,
  } = props || {};

  // Declarative-shape body builder — if `sections:` provided, build the
  // section/item DOM ourselves. Returned as a thunk so signal reads
  // inside (e.g. `value()` / `sections()`) retrigger the renderer's
  // effect-based reconciliation.
  const body = sections
    ? () => {
        const groups = typeof sections === "function" ? sections() : sections;
        const current = typeof value === "function" ? value() : value;
        const out = [];
        for (const g of groups || []) {
          const items = (g.items || []).filter((it) => !it.hidden);
          if (!items.length) continue;
          out.push(
            SidebarSection(
              { header: g.header || undefined },
              ...items.map((it) =>
                SidebarItem(
                  {
                    value: it.value,
                    active: current != null && it.value === current,
                    disabled: !!it.disabled,
                  },
                  Box({ style: { display: "inline-block" } }, it.label),
                  it.count != null
                    ? Box(
                        { style: { className: "pcui-sidebar-count" } },
                        String(it.count),
                      )
                    : null,
                ),
              ),
            ),
          );
        }
        return out;
      }
    : null;

  const passthroughs = {
    [ROOT_ATTR]: "",
    role: "navigation",
    hidden,
    "aria-label": ariaLabel,
  };
  if (variant && variant !== "default") passthroughs["data-variant"] = variant;
  if (density && density !== "default") passthroughs["data-density"] = density;
  passthroughs.ref = (el) => {
    installSidebarBehavior(el, onChange);
    if (typeof ref === "function") ref(el);
  };

  const args = body ? [body] : children;

  return Box(
    {
      ...passthroughs,
      // Merge caller's style on top of the static className hint.
      style: { ...(style || null), className },
    },
    ...args,
  );
}

// ── Behavior wiring (one install per root) ───────────────────────────

function installSidebarBehavior(root, onChange) {
  if (root._pcuiSidebarInit) {
    // Re-installing because the same element was passed to a fresh
    // Sidebar() call — just swap the change handler.
    root._pcuiSidebarOnChange = onChange || null;
    return;
  }
  root._pcuiSidebarInit = true;
  root._pcuiSidebarOnChange = onChange || null;

  root.addEventListener("click", (e) => {
    const item = /** @type {HTMLElement} */ (e.target).closest(`[${ITEM_ATTR}]`);
    if (!item || !root.contains(item)) return;
    if (item.hasAttribute("data-disabled")) return;
    const v = item.getAttribute("data-value");
    activateItem(root, item);
    const handler = root._pcuiSidebarOnChange;
    if (typeof handler === "function") handler(v);
    root.dispatchEvent(
      new CustomEvent("sidebar-change", {
        detail: { value: v, item },
        bubbles: true,
        composed: true,
      }),
    );
  });

  // Imperative .value getter/setter — mirrors the legacy cb-sidebar
  // contract. Setter activates the matching item silently (no event).
  Object.defineProperty(root, "value", {
    configurable: true,
    get() {
      const t = root.querySelector(`[${ITEM_ATTR}][data-active]`);
      return t ? t.getAttribute("data-value") : null;
    },
    set(v) {
      if (v == null) {
        for (const t of root.querySelectorAll(`[${ITEM_ATTR}][data-active]`)) {
          t.removeAttribute("data-active");
        }
        return;
      }
      const match = root.querySelector(
        `[${ITEM_ATTR}][data-value="${CSS.escape(String(v))}"]`,
      );
      if (match) activateItem(root, /** @type {HTMLElement} */ (match));
    },
  });
}

function activateItem(root, item) {
  for (const t of root.querySelectorAll(`[${ITEM_ATTR}]`)) {
    if (t === item) t.setAttribute("data-active", "");
    else t.removeAttribute("data-active");
  }
}
