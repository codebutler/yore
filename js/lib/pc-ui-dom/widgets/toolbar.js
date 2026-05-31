// Toolbar — pc-ui widget that stamps the OS toolbar strip. Absorbed
// from the former <cb-toolbar> + <cb-tool-button> + <cb-menu-button>
// custom-element trio (plus the toolbar block of css/base.css): the
// elements are now plain <div> + <button>s carrying class names the
// widget itself stamps, and the styling is injected globally at module
// load. No custom elements are created.
//
// API (per js/lib/pc-ui/STYLE-CONVENTIONS.md):
//
//   Toolbar({ variant: "default" | "floating" | "card",
//             density: "default" | "compact",
//             onAction?: (act: string) => void,
//             ...passthrough }, ...children)
//     – container strip; bubbles `toolbar-action` events from ToolButton
//       children whose `act` attribute is set. `onAction` is a shim over
//       the same delegation. Plain <button> children are auto-styled
//       with the same look as ToolButton (preserved DX from the original
//       cb-toolbar `<cb-toolbar><button>…</button></cb-toolbar>` shape).
//
//   ToolButton({ act?: string, icon?: boolean, ...buttonProps }, ...children)
//     – wraps Button() with variant: "toolbar". `icon: true` flips on the
//       borderless icon-only modifier. Click bubbles `toolbar-action`
//       with the act string in detail.
//
//   MenuButton({ variant: "default" | "compact",
//                items?: () => Array<{label, action, indicator?, current?, disabled?, separator?}>,
//                ...buttonProps }, ...children)
//     – toolbar button that opens a popup menu (via js/menu.js's
//       openMenu()). `variant: "compact"` suppresses the caret affordance.
//       `items` is an imperative provider (function or array); the
//       declarative `<cb-menu-item>` / `<cb-menu-separator>` light-DOM
//       child pattern is NOT carried forward — no app used it, and the
//       menu agent's openMenu() owns popup rendering.
//
// MenuItem / MenuSeparator: intentionally NOT exported. The menu system
// (js/menu.js openMenu({ items: [...] })) takes its items as plain
// objects; there is no DX gain from synthetic marker widgets.

import { h } from "../renderer.js";
import { injectGlobalCss } from "../inject-global.js";
import { openMenu, closeAllMenus } from "../../../menu.js";

// ── Global CSS ──────────────────────────────────────────────────────
// Verbatim port of the toolbar block in css/base.css (lines 670-747).
// The .cb-toolbar-btn / cb-toolbar-btn--icon class names are kept
// unchanged so per-app stylesheets that target them (sheet, page,
// groove, cam, …) keep matching without an audit pass. The legacy
// `cb-toolbar` element-name selector is translated to the class-based
// equivalent stamped by this widget (.pcui-toolbar).

const TOOLBAR_CSS = `
/* Toolbar — the shared chrome strip every app's toolbar should use.
   The widget stamps .pcui-toolbar on the host; .cb-toolbar-btn is the
   shared button class used by toolbar buttons and any plain <button>
   child of the strip. */
.pcui-toolbar {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  min-height: 30px;
  gap: 4px;
  padding: 4px 6px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
  box-sizing: border-box;
  min-width: 0;
  /* Default to clipping toolbar overflow — apps with toolbars wider than
     their windows used to bleed buttons out the right edge. Apps that
     want a scrolling toolbar opt in via overflow-x: auto in their own
     style sheet. */
  overflow: hidden;
}
.pcui-toolbar--floating {
  position: absolute;
  border: 1px solid rgb(var(--c-accent) / 0.45);
  background: var(--bg-window);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
}
.pcui-toolbar--card {
  border-bottom: none;
  background: transparent;
}
.pcui-toolbar--compact {
  min-height: 22px;
  padding: 2px 4px;
  gap: 2px;
}

html.mobile .pcui-toolbar {
  flex-wrap: wrap;
  row-gap: 6px;
  min-height: 44px;
  padding: 4px 8px;
  gap: 6px;
}

/* Toolbar button. Default is a bordered chrome-style button matching
   the project's accent vocabulary; the --icon modifier drops the border
   for borderless icon nav buttons. The selector also catches plain
   <button> children of .pcui-toolbar so apps don't have to remember to
   add the class. Inline-flex + center keeps icon-only buttons visually
   balanced. */
.cb-toolbar-btn,
.pcui-toolbar > button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 3px 10px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.04em;
  line-height: 1;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: var(--bg-button);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
  flex: 0 0 auto;
  min-width: 0;
}
.cb-toolbar-btn:hover:not(:disabled):not([disabled]),
.pcui-toolbar > button:hover:not(:disabled) {
  background: rgb(var(--c-accent) / 0.12);
}
.cb-toolbar-btn:active:not(:disabled):not([disabled]),
.pcui-toolbar > button:active:not(:disabled) {
  background: rgb(var(--c-accent) / 0.2);
}
/* Active toolstate (Bold/Italic pressed-down look while the selection
   matches the format). */
.cb-toolbar-btn[data-active="true"],
.pcui-toolbar > button[data-active="true"] {
  background: rgb(var(--c-accent) / 0.22);
  border-color: rgb(var(--c-accent) / 0.7);
}
.cb-toolbar-btn:disabled,
.cb-toolbar-btn[disabled],
.pcui-toolbar > button:disabled {
  opacity: 0.4;
  cursor: var(--cursor-default);
  pointer-events: none;
}
.cb-toolbar-btn--icon {
  width: 24px;
  height: 22px;
  padding: 0;
  border-color: transparent;
  background: transparent;
}
.cb-toolbar-btn--icon:hover:not(:disabled):not([disabled]) {
  border-color: rgb(var(--c-accent) / 0.55);
  color: rgb(var(--c-accent) / 1);
}
.cb-toolbar-btn--icon .px-icon,
.pcui-toolbar > button .px-icon {
  width: 14px;
  height: 14px;
}

/* MenuButton — toolbar button that opens a popup menu. Auto-appends a
   ▾ caret unless the compact variant is in use. */
.pcui-menu-button:not(.pcui-menu-button--compact)::after {
  content: '▾';
  margin-left: 4px;
  font-size: 11px;
  line-height: 1;
  opacity: 0.7;
}

/* Dark-mode tint — alpha-tweaked border/background that doesn't fall
   out of the token system. Most rules already flip via --c-* tokens. */
@media (prefers-color-scheme: dark) {
  .pcui-toolbar {
    border-bottom-color: rgb(var(--c-accent) / 0.25);
    background: rgb(var(--c-accent) / 0.03);
  }
}

/* Mobile button sizing — applies to every toolbar across the app
   (Filer, Browser, Cards, Cam, Groove, Registry, …). */
html.mobile .pcui-toolbar button,
html.mobile .pcui-toolbar select {
  min-height: 36px;
  min-width: 36px;
  font-size: 16px;
}
html.mobile .pcui-toolbar .filter-btn {
  font-size: 17px;
  padding: 8px 14px;
  line-height: 20px;
}
html.mobile .pcui-toolbar .px-icon {
  width: 20px;
  height: 20px;
}
html.mobile .pcui-toolbar input[type="text"],
html.mobile .pcui-toolbar input:not([type]) {
  font-size: 16px;
  min-height: 36px;
  padding: 6px 10px;
}
`;

injectGlobalCss(TOOLBAR_CSS);

// Also build a CSSStyleSheet copy so the shared base-sheet bundle
// (`app-styles.js`) can adopt the same rules into every app shadow root.
// Body chrome inside the shadow boundary needs these matchers too. Built
// lazily so headless bun test environments without CSSStyleSheet don't
// fail at module evaluation.
let _toolbarSheet = null;
export function toolbarSheet() {
  if (_toolbarSheet) return _toolbarSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(TOOLBAR_CSS);
  } catch (e) {
    sheet.replace(TOOLBAR_CSS).catch(() => {});
  }
  _toolbarSheet = sheet;
  return _toolbarSheet;
}

// ── Toolbar ──────────────────────────────────────────────────────────

/** @param {any} props */
export function Toolbar(props, ...children) {
  const {
    variant,
    density,
    onAction,
    className,
    hidden,
    ref,
    style: callerStyle,
    ...rest
  } = props || {};
  const cls = ["pcui-toolbar"];
  if (variant && variant !== "default") cls.push(`pcui-toolbar--${variant}`);
  if (density === "compact") cls.push("pcui-toolbar--compact");
  if (className) cls.push(className);
  // Merge the toolbar's static class list into the style object's className
  // field so the renderer's writeStyleProp preserves it alongside the
  // emotion-generated class for callerStyle. Passing class+style separately
  // would let h()'s setProperty('class') clobber whichever set ran last.
  const classString = cls.join(" ");
  const style = callerStyle
    ? { ...callerStyle, className: classString }
    : { className: classString };
  return h(
    "div",
    {
      style,
      role: "toolbar",
      hidden,
      ref: (el) => {
        // Delegate clicks on any descendant carrying `data-pcui-act`
        // (the ToolButton convention) up to onAction(). Mirrors the
        // legacy <cb-toolbar> behaviour. We attach a real
        // `toolbar-action` CustomEvent so listeners installed via
        // addEventListener (e.g. existing migration code) keep working.
        el.addEventListener("click", (e) => {
          const t = /** @type {HTMLElement} */ (e.target);
          const btn = t.closest("[data-pcui-act]");
          if (!btn || !el.contains(btn)) return;
          if (btn.hasAttribute("disabled")) return;
          const act = btn.getAttribute("data-pcui-act");
          if (act == null) return;
          el.dispatchEvent(
            new CustomEvent("toolbar-action", {
              detail: { act, button: btn },
              bubbles: true,
            }),
          );
          if (typeof onAction === "function") onAction(act);
        });
        if (typeof ref === "function") ref(el);
      },
      ...rest,
    },
    ...children,
  );
}

// ── ToolButton ───────────────────────────────────────────────────────
// Aligns with Button({ variant: "toolbar" }) — same class names, same
// per-app CSS hook (`.cb-toolbar-btn`). Direct h("button", …) rather
// than going through Button() so the recipe-driven styling doesn't
// fight the .cb-toolbar-btn rules.

/** @param {any} props */
export function ToolButton(props, ...children) {
  const {
    act,
    icon,
    title,
    ariaLabel,
    disabled,
    active,
    className,
    onClick,
    ref,
    ...rest
  } = props || {};
  const cls = ["cb-toolbar-btn"];
  if (icon) cls.push("cb-toolbar-btn--icon");
  if (className) cls.push(className);
  return h(
    "button",
    {
      type: "button",
      class: cls.join(" "),
      "data-pcui-act": act,
      "data-active": active,
      title,
      "aria-label": ariaLabel,
      disabled,
      onClick,
      ref,
      ...rest,
    },
    ...children,
  );
}

// ── MenuButton ──────────────────────────────────────────────────────
// A toolbar button that opens a popup via openMenu(). Items may be an
// array OR a function returning an array; the function form is awaited
// (cam's filter list, recent files, etc. are async). When `items` is
// absent, the caller is expected to wire `onClick` and call openMenu()
// directly.

/** @param {any} props */
export function MenuButton(props, ...children) {
  const {
    variant,
    items,
    title,
    ariaLabel,
    disabled,
    className,
    onClick,
    ref,
    ...rest
  } = props || {};
  const cls = ["cb-toolbar-btn", "pcui-menu-button"];
  if (variant === "compact") cls.push("pcui-menu-button--compact");
  if (className) cls.push(className);
  return h(
    "button",
    {
      type: "button",
      class: cls.join(" "),
      title,
      "aria-label": ariaLabel,
      "aria-haspopup": "menu",
      disabled,
      ref,
      onClick: async (e) => {
        if (typeof onClick === "function") onClick(e);
        if (e.defaultPrevented) return;
        if (items == null) return;
        const host = /** @type {HTMLElement} */ (e.currentTarget);
        if (host.getAttribute("aria-expanded") === "true") {
          closeAllMenus();
          return;
        }
        const resolved = typeof items === "function" ? await items() : items;
        if (!resolved || resolved.length === 0) return;
        const r = host.getBoundingClientRect();
        host.setAttribute("aria-expanded", "true");
        openMenu({
          x: r.left,
          y: r.bottom,
          items: resolved,
          onClose: () => host.removeAttribute("aria-expanded"),
        });
      },
      ...rest,
    },
    ...children,
  );
}
