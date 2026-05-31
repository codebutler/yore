// Tabs — pc-ui widget. Renders a tab strip from Box + button primitives,
// inlining the chrome via emotion `style: {}` (no `cb-tabs.css`, no
// `cb-tabs` / `cb-tab` custom elements). Absorbed in Phase 1B from the
// former <cb-tabs> + <cb-tab> pair.
//
// Public API:
//
//   Tabs({
//     variant: "default" | "subtle" | "segmented" | "pills",
//     size:    "sm" | "md",
//     value:   string | () => string,                   // active tab value
//     onChange: (newValue) => void,                     // change handler
//     items:   [{ value, label, disabled?, title?, ariaLabel? }],
//     className?, ariaLabel?, hidden?, ref?, style?,
//   })
//
// Variants:
//   default   — bordered tabs that overlap the strip's bottom border
//               when active (classic OS-9 tab control). Strip has an
//               accent-tinted background + a 1px bottom border.
//   subtle    — quieter strip for nested sub-tab rows. No strip
//               background, smaller tabs, dimmer dividers (the calendar
//               sub-tabs / weave devtools / viewer Pages/Find tabs).
//   segmented — connected boxed tabs: tabs share a single border between
//               each pair (the last gets its right border back), no
//               strip background. Calendar's view switcher (month / week
//               / day / agenda) — today done with per-app override CSS,
//               now baked into the widget.
//   pills     — rounded, free-standing tabs. For filter strips like
//               Glyphs's icon-set filter row — no shared underline, each
//               tab is its own pill.
//
// Click → emits `onChange(value)` AND dispatches a `tab-change`
// CustomEvent from the host so any legacy `addEventListener("tab-change")`
// consumer keeps working. The host also exposes:
//   * an imperative `el.value = "foo"` IDL setter (silent — no event,
//     matching the legacy <cb-tabs> setter contract)
//   * a `setValue(v)` method (same behavior as the setter)
//
// The host is a plain `<div data-pcui-tabs="…">`, NOT a custom element —
// the only DOM that survived from the absorbed cb-tabs is the
// click-delegation pattern and the IDL setter shape, both reimplemented
// here via standard event listeners + a `defineProperty`.

import { h } from "../renderer.js";

// ── Variant style recipes ────────────────────────────────────────────
// Inlined verbatim from the former css/cb-tabs.css plus the per-app
// override rules we're absorbing (segmented from calendar, pills as a
// new shape). Each variant produces { strip, tab } — two emotion-shaped
// style objects with nested `&[data-active]` / `&:hover` branches that
// reconcile into real CSS rules via the per-window emotion instance.

const STRIP_BASE = {
  flex: "0 0 auto",
  display: "flex",
  flexWrap: "nowrap",
  gap: "2px",
  padding: "4px 6px 0",
  background: "rgb(var(--c-accent) / 0.08)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
  overflowX: "auto",
  overflowY: "hidden",
  scrollbarWidth: "thin",
};

const TAB_BASE = {
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  padding: "4px 14px 5px",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  borderBottom: "none",
  background: "rgb(var(--c-accent) / 0.04)",
  color: "rgb(var(--c-fg) / 0.65)",
  cursor: "var(--cursor-pointer)",
  marginBottom: "-1px", // overlap the strip's bottom border when active
  whiteSpace: "nowrap",
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "4px",
  userSelect: "none",
  outline: "none",
  "&:hover": { color: "rgb(var(--c-fg) / 0.9)" },
  "&:focus-visible": {
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  },
  "&[data-active]": {
    background: "rgb(var(--c-accent) / 0.16)",
    color: "rgb(var(--c-fg) / 0.95)",
    borderColor: "rgb(var(--c-accent) / 0.65)",
    borderBottom: "1px solid rgb(var(--c-accent) / 0.16)",
    fontWeight: 600,
  },
  "&[disabled]": { opacity: 0.4, pointerEvents: "none" },
};

const SUBTLE_STRIP = {
  ...STRIP_BASE,
  background: "transparent",
  padding: "3px 6px 0",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
};

const SUBTLE_TAB = {
  ...TAB_BASE,
  fontSize: "13px",
  padding: "2px 10px 3px",
  border: "1px solid rgb(var(--c-accent) / 0.25)",
  borderBottom: "none",
  background: "rgb(var(--c-accent) / 0.03)",
  color: "rgb(var(--c-fg) / 0.6)",
  "&:hover": { color: "rgb(var(--c-fg) / 0.9)" },
  "&:focus-visible": {
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  },
  "&[data-active]": {
    background: "rgb(var(--c-accent) / 0.12)",
    color: "rgb(var(--c-fg) / 0.95)",
    borderColor: "rgb(var(--c-accent) / 0.5)",
    borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
    fontWeight: 600,
  },
  "&[disabled]": { opacity: 0.4, pointerEvents: "none" },
};

// Segmented — connected boxed tabs (icon-only or short-label switchers).
// Tabs share a left border with the next tab; the last one re-adds the
// right border. No negative margin or bottom-border dance — these don't
// "tab over" anything; they're a unified pill row.
const SEGMENTED_STRIP = {
  flex: "0 0 auto",
  display: "inline-flex",
  flexWrap: "nowrap",
  gap: 0,
  padding: 0,
  background: "transparent",
  border: "none",
  overflow: "visible",
};

const SEGMENTED_TAB = {
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  padding: "0 10px",
  height: "22px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  borderRight: "none",
  borderRadius: 0,
  background: "transparent",
  color: "inherit",
  cursor: "var(--cursor-pointer)",
  marginBottom: 0,
  whiteSpace: "nowrap",
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "4px",
  userSelect: "none",
  outline: "none",
  "&:last-child": { borderRight: "1px solid rgb(var(--c-accent) / 0.4)" },
  "&:hover": { background: "rgb(var(--c-accent) / 0.15)" },
  "&:focus-visible": {
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  },
  "&[data-active]": {
    background: "rgb(var(--c-accent) / 0.25)",
    color: "inherit",
    borderColor: "rgb(var(--c-accent) / 0.4)",
    fontWeight: "bold",
  },
  "&[disabled]": { opacity: 0.4, pointerEvents: "none" },
};

// Pills — rounded, individual tabs. Like a filter row. Free-standing,
// no strip-level underline, modest rounding on each tab.
const PILLS_STRIP = {
  flex: "0 0 auto",
  display: "flex",
  flexWrap: "nowrap",
  gap: "6px",
  padding: "4px 6px",
  background: "transparent",
  border: "none",
  overflowX: "auto",
  overflowY: "hidden",
};

const PILLS_TAB = {
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  padding: "3px 12px",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  borderRadius: "999px",
  background: "rgb(var(--c-accent) / 0.04)",
  color: "rgb(var(--c-fg) / 0.65)",
  cursor: "var(--cursor-pointer)",
  marginBottom: 0,
  whiteSpace: "nowrap",
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "4px",
  userSelect: "none",
  outline: "none",
  "&:hover": { color: "rgb(var(--c-fg) / 0.9)" },
  "&:focus-visible": {
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  },
  "&[data-active]": {
    background: "rgb(var(--c-accent) / 0.2)",
    color: "rgb(var(--c-fg) / 0.95)",
    borderColor: "rgb(var(--c-accent) / 0.55)",
    fontWeight: 600,
  },
  "&[disabled]": { opacity: 0.4, pointerEvents: "none" },
};

// Size knob — `sm` shrinks the tab text + padding a touch without
// disturbing the variant chrome.
const SIZE_SM_TAB = {
  fontSize: "13px",
  padding: "2px 10px",
};

function resolveStripStyle(variant) {
  switch (variant) {
    case "subtle":
      return SUBTLE_STRIP;
    case "segmented":
      return SEGMENTED_STRIP;
    case "pills":
      return PILLS_STRIP;
    default:
      return STRIP_BASE;
  }
}

function resolveTabStyle(variant, size) {
  let s;
  switch (variant) {
    case "subtle":
      s = SUBTLE_TAB;
      break;
    case "segmented":
      s = SEGMENTED_TAB;
      break;
    case "pills":
      s = PILLS_TAB;
      break;
    default:
      s = TAB_BASE;
  }
  if (size === "sm") s = { ...s, ...SIZE_SM_TAB };
  return s;
}

// ── Tabs widget ──────────────────────────────────────────────────────

/**
 * @param {{
 *   variant?: "default" | "subtle" | "segmented" | "pills",
 *   size?: "sm" | "md",
 *   value?: string | (() => string),
 *   onChange?: (v: string) => void,
 *   items?: Array<{value: string, label: any, disabled?: boolean, title?: string, ariaLabel?: string}> | (() => any[]),
 *   className?: string,
 *   ariaLabel?: string,
 *   hidden?: boolean,
 *   ref?: (el: HTMLElement) => void,
 *   style?: any,
 * }} props
 */
export function Tabs(props) {
  const {
    variant,
    size,
    value,
    onChange,
    items,
    className,
    ariaLabel,
    hidden,
    ref,
    style: extraStyle,
  } = props || {};

  const baseStrip = resolveStripStyle(variant);
  // Caller-supplied `style: {}` merges on top of the variant baseline,
  // mirroring the styled() composition contract (shallow merge — nested
  // branches like &[data-active] are wholesale-replaced if both sides
  // set them). Legacy `className` (Phase 0 deprecation) rides through
  // the style bag so the renderer's writeStyleProp picks it up alongside
  // the emotion-hashed class without clobbering it via a top-level
  // `class:` prop write-after-style.
  //
  // If the caller passed `style: () => ({...})` (reactive), wrap the
  // merge in a thunk so emotion's effect-driven reconciliation keeps
  // tracking the signal reads.
  const stripStyle =
    typeof extraStyle === "function"
      ? () => ({
          ...baseStrip,
          ...(extraStyle() || null),
          ...(className ? { className } : null),
        })
      : {
          ...baseStrip,
          ...(extraStyle || null),
          ...(className ? { className } : null),
        };
  const tabStyle = resolveTabStyle(variant, size);

  return h(
    "box",
    {
      style: stripStyle,
      role: "tablist",
      "aria-label": ariaLabel,
      hidden,
      "data-pcui-tabs": variant || "default",
      ref: (el) => {
        installTabsInstanceAPI(el, { onChange });
        if (typeof ref === "function") ref(el);
      },
    },
    () => {
      const list = typeof items === "function" ? items() : items;
      const current = typeof value === "function" ? value() : value;
      return (list || []).map((it) =>
        Tab({
          value: it.value,
          label: it.label,
          disabled: it.disabled,
          title: it.title,
          ariaLabel: it.ariaLabel,
          style: tabStyle,
          active: current != null && it.value === current,
        }),
      );
    },
  );
}

// ── Per-tab button ───────────────────────────────────────────────────
// Real <button> so Space/Enter activation + focus-visible rings + the
// :disabled pseudoclass all come for free.

function Tab(props) {
  const { value: v, label, disabled, title, ariaLabel, style, active } = props;
  // `label` may be a string, a single node, OR an array of children
  // (text + badge). Normalize so the children spread cleanly into h().
  const labelArgs = Array.isArray(label) ? label : [label];
  return h(
    "button",
    {
      type: "button",
      style,
      role: "tab",
      "aria-selected": active ? "true" : "false",
      "data-active": active ? "" : undefined,
      "data-tab-value": v,
      disabled: !!disabled,
      title,
      "aria-label": ariaLabel,
      tabIndex: disabled ? -1 : 0,
      onClick: disabled
        ? undefined
        : (e) => {
            // Walk up to the host strip. Dispatching from the strip
            // preserves the legacy `tab-change` event contract; the host's
            // `_setActiveValue` flips data-active on every sibling tab.
            const btn = /** @type {HTMLElement} */ (e.currentTarget);
            const host = btn.closest("[data-pcui-tabs]");
            if (host && /** @type {any} */ (host)._setActiveValue) {
              /** @type {any} */ (host)._setActiveValue(v, btn);
            }
          },
    },
    ...labelArgs,
  );
}

// ── Host instance API ────────────────────────────────────────────────
// Sets up the legacy `tabsEl.value = "foo"` IDL setter + the `tab-change`
// CustomEvent dispatch on the strip host, plus a `setValue(v)` alias.
// Buttons inside the strip call `_setActiveValue(v, srcTab)` on click.

function installTabsInstanceAPI(host, { onChange }) {
  /** @type {any} */ const h2 = host;
  // Always refresh the onChange callback — a re-render with a new handler
  // replaces the old reference without re-installing the rest of the API.
  h2._tabsOnChange = onChange || null;

  if (h2._tabsApiInstalled) return;
  h2._tabsApiInstalled = true;

  // _setActiveValue(value, [tab]) — internal: flips data-active on the
  // matching tab button, dispatches `tab-change`, calls onChange.
  // Buttons fire this from their click handler.
  h2._setActiveValue = function _setActiveValue(value, srcTab) {
    activateInternal(h2, value);
    h2.dispatchEvent(
      new CustomEvent("tab-change", {
        detail: {
          value,
          tab:
            srcTab ||
            h2.querySelector(`[data-tab-value="${cssEscape(String(value))}"]`),
        },
        bubbles: true,
      }),
    );
    if (h2._tabsOnChange) h2._tabsOnChange(value);
  };

  // IDL property: `el.value` reads the active tab's data-tab-value;
  // `el.value = "foo"` flips active SILENTLY (no event), matching the
  // legacy <cb-tabs> setter contract — callers use this to sync the strip
  // with their own state without triggering re-entrant change handlers.
  Object.defineProperty(h2, "value", {
    configurable: true,
    get() {
      const t = this.querySelector("[data-tab-value][data-active]");
      return t ? t.getAttribute("data-tab-value") : null;
    },
    set(v) {
      activateInternal(this, v);
    },
  });

  // `setValue(v)` — alias on the host for callers that prefer the method
  // form (preserved from the public contract in the task brief).
  h2.setValue = function setValue(v) {
    activateInternal(h2, v);
  };
}

function activateInternal(host, value) {
  const match = String(value);
  for (const t of host.querySelectorAll("[data-tab-value]")) {
    if (t.getAttribute("data-tab-value") === match) {
      t.setAttribute("data-active", "");
      t.setAttribute("aria-selected", "true");
    } else {
      t.removeAttribute("data-active");
      t.setAttribute("aria-selected", "false");
    }
  }
}

function cssEscape(s) {
  if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(s);
  return String(s).replace(/[^\w-]/g, (c) => `\\${c}`);
}
