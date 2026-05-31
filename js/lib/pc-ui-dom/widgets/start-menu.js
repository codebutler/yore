// StartMenu — pc-ui widget that stamps the OS Start menu chrome and
// returns a host element. Absorbed from the former <cb-start-menu>
// custom-element + css/cb-start-menu.css pair. The chrome stamping,
// slide animation, outside-click-to-close, and styling all live here;
// the consumer (js/taskbar/start-menu.js) still owns the imperative
// content building (lazy submenus, hover-safe-zone, keyboard nav,
// Quick Launch strip hosting, right-click pin/unpin) because those
// behaviors are too rich to fold into a declarative API.
//
// Public API:
//
//   StartMenu({
//     items?:   Array<{ label, icon?, onClick?, separator?, submenu? }>,
//     anchor?:  HTMLElement,   // start button — positions the menu
//     onClose?: () => void,    // invoked on outside-click (excluding anchor/submenus)
//     visible?: boolean,       // schedules .open class on next frame for slide-in
//   })
//
// Returns: the host element (un-mounted) — a free-form `<cb-start-menu>`
// HTMLUnknownElement (no longer a registered custom element, but the
// tag survives so existing tag-name selectors keep matching). The
// caller appends it to document.body and may also append further
// content imperatively (the consumer uses this for the sidebar, Quick
// Launch strip, and async-built rows). The `.cb-start-menu` class is
// also stamped for consumers that prefer to match by class.
//
// CSS — the chrome rules (slide animation, sidebar, list, item rows,
// submenu, mobile drill-down, back row) are injected globally at
// module-load via emotion's injectGlobal. Selectors are unchanged from
// the former css/cb-start-menu.css so existing consumer code that
// queries `.cb-start-item`, `.cb-start-submenu`, etc. keeps matching.

import { injectGlobalCss } from "../inject-global.js";
import { applyIconMaskStyle } from "../../pc-ui-recipes/icon.js";

// ── Global chrome CSS ───────────────────────────────────────────────
// Verbatim port of css/cb-start-menu.css. The legacy file targeted both
// the `cb-start-menu` custom-element tag AND the `.cb-start-menu` class;
// the widget no longer creates a custom element, so only the class
// selectors are needed — but we keep the tag rules too for any stray
// consumer code still building the element by tag name.

const CHROME_CSS = `
/* Start menu — anchored above the start button. Matches the CRT chrome
   aesthetic: VT323, accent borders, scanline texture, no Win95 bevels. */

cb-start-menu, .cb-start-menu {
  display: flex;
  flex-direction: row;
  position: fixed;
  z-index: var(--z-modal);
  min-width: 224px;
  max-width: 304px;
  max-height: 70vh;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.6);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  font-family: 'VT323', monospace;
  font-size: 15px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  /* Slide up from fully behind the taskbar — no fade. The taskbar's
     higher z-index covers the menu while it travels, so the menu
     visibly emerges from above the start button. */
  transform: translateY(100%);
  transition: transform 180ms ease-out;
}
cb-start-menu.open, .cb-start-menu.open {
  transform: translateY(0);
}
cb-start-menu.closing, .cb-start-menu.closing {
  transform: translateY(100%);
}

/* Win2k-style sidebar — vertical strip, brand text rotated -90° so it
   reads bottom-to-top. The rotated span keeps its natural horizontal
   layout box; flex centers it inside the narrow strip and the parent's
   overflow:hidden clips the long sides of the rotated bounding box. */
.cb-start-sidebar {
  flex: 0 0 24px;
  align-self: stretch;
  background: var(--bg-window);
  border-right: 1px solid rgb(var(--c-accent) / 0.35);
  position: relative;
  overflow: hidden;
}
.cb-start-sidebar-text {
  position: absolute;
  left: 50%;
  bottom: 12px;
  /* Pivot around the unrotated bottom-left corner so the rotated text's
     bottom edge ends up at \`bottom: 12px\`. translateX nudges right by
     ~half a line-height to keep the rotated strip horizontally centered
     in the 24px sidebar (which is otherwise off-center because the
     rotation extends only to the LEFT of the pivot). */
  transform-origin: left bottom;
  transform: translateX(0.6em) rotate(-90deg);
  white-space: nowrap;
  font-family: 'VT323', monospace;
  font-size: 18px;
  letter-spacing: 0.18em;
  color: rgb(var(--c-accent) / 0.9);
}

.cb-start-list {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.03) 1px, rgb(var(--c-accent) / 0.03) 2px
  );
}

.cb-start-separator {
  height: 1px;
  background: rgb(var(--c-accent) / 0.35);
}

.cb-start-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 12px;
  cursor: var(--cursor-pointer);
  /* Match the icon's 16px box so flex centers them on the same axis.
     VT323's glyph sits high in a larger line-box, which made the text
     read as offset upward against the icon. */
  line-height: 16px;
  /* Single source of truth for label + icon color (px-icon paints with
     currentColor). Same tone as cb-context-menu-item. */
  color: rgb(var(--c-fg) / 0.85);
}
.cb-start-item:hover,
.cb-start-item.is-highlighted {
  background: rgb(var(--c-accent) / 0.10);
}
.cb-start-empty {
  cursor: var(--cursor-default);
  opacity: 0.5;
  font-style: italic;
}
.cb-start-empty:hover {
  background: none;
  color: inherit;
}
/* Structural rules come from .cb-glyph in base.css — only size vars
   are tuned here. Tight 16px box for menu rows; smaller overlay. */
.cb-start-icon {
  --cb-glyph-size: 16px;
  --cb-glyph-icon: 16px;
  --cb-glyph-overlay: 9px;
  --cb-glyph-overlay-offset: -3px;
  /* Alias/shared corner mark — proportionally smaller than at desktop/
     Filer size so it doesn't eat half of a 16px icon. Content size 6
     + 1px border each side = 8px visual (~50% of the icon). */
  --cb-glyph-badge: 6px;
  --cb-glyph-accent: 1;
}
.cb-start-item .cb-start-label {
  flex: 1 1 auto;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  /* The bare .cb-start-label rule in the taskbar's injected chrome
     CSS (js/lib/pc-ui-dom/widgets/taskbar.js) paints the start BUTTON's
     command glyph with c-accent. Menu items reuse the same class name,
     so without this more-specific override the labels here would
     render in accent instead of c-fg. Keep this rule in lockstep with
     .cb-start-item's color (icon inherits via currentColor). */
  color: rgb(var(--c-fg) / 0.85);
}
.cb-start-arrow {
  flex: 0 0 auto;
  color: rgb(var(--c-fg) / 0.55);
  font-size: 11px;
}

.cb-start-submenu {
  /* Mounted on document.body so position:fixed escapes the parent's
     transform clip — JS places left/top. */
  display: block;
  position: fixed;
  z-index: calc(var(--z-modal) + 1);
  min-width: 180px;
  max-width: 240px;
  max-height: 70vh;
  overflow-y: auto;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.6);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  font-family: 'VT323', monospace;
  font-size: 15px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.03) 1px, rgb(var(--c-accent) / 0.03) 2px
  );
  /* Slide-in from the left edge of the parent menu. */
  transform-origin: left top;
  transform: translateX(-8px);
  opacity: 0;
  transition: transform 120ms ease-out, opacity 120ms ease-out;
}
.cb-start-submenu.open  { transform: translateX(0);    opacity: 1; }
.cb-start-submenu.closing { transform: translateX(-6px); opacity: 0; }

/* Mobile: full-screen overlay. */
@media (max-width: 640px) {
  cb-start-menu, .cb-start-menu {
    left: 0 !important;
    right: 0 !important;
    bottom: 28px !important;
    max-width: 100vw;
    max-height: calc(100vh - 28px);
  }
  .cb-start-submenu {
    left: 0 !important;
    right: 0 !important;
    top: auto !important;
    bottom: 0 !important;
    max-width: 100vw;
  }
}

/* Mobile (touch): taskbar lives at the top, so the menu drops downward.
   Reverse the slide direction so it emerges from behind the bar above.
   Always fills the viewport below the bar — every level (root + every
   submenu) covers the same full-screen rectangle. */
html.mobile cb-start-menu, html.mobile .cb-start-menu {
  transform: translateY(-100%);
  top: calc(40px + env(safe-area-inset-top)) !important;
  bottom: 0 !important;
  height: auto;
  max-height: none;
}
html.mobile cb-start-menu.open, html.mobile .cb-start-menu.open {
  transform: translateY(0);
}
html.mobile cb-start-menu.closing, html.mobile .cb-start-menu.closing {
  transform: translateY(-100%);
}

/* Mobile submenu: drill-down replacement instead of a pop-out flyout.
   Slides in from the right and fills the same full-screen rectangle as
   the root menu, so each level completely covers the previous. A back
   row prepended by start-menu.js handles the pop. */
html.mobile .cb-start-submenu {
  position: fixed !important;
  left: 0 !important;
  right: 0 !important;
  top: calc(40px + env(safe-area-inset-top)) !important;
  bottom: 0 !important;
  width: 100vw;
  min-width: 0;
  max-width: 100vw;
  height: auto;
  max-height: none;
  transform: translateX(100%);
  transition: transform 180ms ease-out, opacity 0s;
  opacity: 1;
}
html.mobile .cb-start-submenu.open { transform: translateX(0); }
html.mobile .cb-start-submenu.closing { transform: translateX(100%); opacity: 1; }

/* Bigger row targets in every start-menu list on mobile. */
html.mobile .cb-start-item {
  min-height: 44px;
  padding: 8px 16px;
  font-size: 17px;
  gap: 12px;
}
html.mobile .cb-start-icon { --cb-glyph-size: 22px; --cb-glyph-icon: 22px; }
html.mobile .cb-start-arrow { font-size: 18px; }
/* VT323's glyph metrics leave the text sitting high in its line-box;
   flex centering aligns it to the row's vertical midpoint. */
html.mobile .cb-start-label {
  display: flex;
  align-items: center;
}

/* Back row at the top of each mobile submenu — prepended by start-menu.js.
   Sticky so it stays pinned while the list scrolls. Opaque background
   (matches the menu chrome) so rows scrolling beneath don't show through. */
.cb-start-back {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  min-height: 44px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
  background: var(--bg-window);
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.05) 1px, rgb(var(--c-accent) / 0.05) 2px
  );
  color: rgb(var(--c-accent) / 0.95);
  cursor: var(--cursor-pointer);
  font-weight: 500;
  letter-spacing: 0.04em;
}
.cb-start-back::before {
  content: '';
  display: inline-block;
  width: 8px;
  height: 8px;
  border-left: 2px solid currentColor;
  border-bottom: 2px solid currentColor;
  transform: rotate(45deg);
  margin-right: 4px;
}
.cb-start-back:active {
  background: rgb(var(--c-accent) / 0.18);
}
`;

injectGlobalCss(CHROME_CSS);

// ── StartMenu widget ────────────────────────────────────────────────
// Returns the host element. The consumer appends it to document.body,
// fills in its content (sidebar, list rows, Quick Launch strip), wires
// hover-safe-zone / keyboard nav / right-click pin on the rows, and
// drives the open/close animation by toggling the `.open` / `.closing`
// classes (or by passing `visible` for the initial open).
//
// All four props are OPTIONAL — the consumer in js/taskbar/start-menu.js
// is heavily imperative (lazy submenus, hover safe-zone, Quick Launch
// hosting, right-click context menus) and supplies its own row
// builder. Today the chrome host + outside-click + open animation flow
// through the widget; the row-rendering hook here is a convenience for
// callers that just want a static menu.

/**
 * @param {{
 *   items?: Array<{
 *     label?: string,
 *     icon?: string|Node,
 *     onClick?: () => void,
 *     separator?: boolean,
 *     submenu?: any,
 *   }>,
 *   anchor?: HTMLElement,
 *   onClose?: () => void,
 *   visible?: boolean,
 * }} [props]
 */
export function StartMenu(props) {
  const { items, anchor, onClose, visible } = props || {};

  // Build the host as a `<cb-start-menu>` element. Even though the
  // custom element class is gone (the tag-name → class mapping was
  // deleted with cb-start-menu.js), the tag still works — browsers
  // treat unknown tags as HTMLUnknownElement, which behaves like a
  // div for layout. Keeping the tag name preserves every existing
  // outside-click exemption selector that matches `cb-start-menu`
  // (see drop-targets.js, desktop/context-menu.js, window-manager,
  // quick-launch.js, crosshair). The `.cb-start-menu` class is also
  // stamped for consumers that prefer to match by class.
  const host = document.createElement("cb-start-menu");
  host.className = "cb-start-menu";

  // If items were passed, render the default row structure. Consumers
  // that need richer rows (icons, submenu arrows, right-click pins)
  // skip this path and fill the host imperatively.
  if (Array.isArray(items) && items.length) {
    const list = document.createElement("div");
    list.className = "cb-start-list";
    host.appendChild(list);
    for (const it of items) {
      if (it && it.separator) {
        const sep = document.createElement("div");
        sep.className = "cb-start-separator";
        list.appendChild(sep);
        continue;
      }
      const row = document.createElement("div");
      row.className = "cb-start-item";
      if (it.icon) {
        if (typeof it.icon === "string") {
          const ico = document.createElement("span");
          ico.classList.add("cb-start-icon");
          applyIconMaskStyle(ico, it.icon);
          row.appendChild(ico);
        } else if (it.icon instanceof Node) {
          row.appendChild(it.icon);
        }
      }
      const lbl = document.createElement("span");
      lbl.className = "cb-start-label";
      lbl.textContent = it.label || "";
      row.appendChild(lbl);
      if (it.submenu) {
        const arr = document.createElement("span");
        arr.className = "cb-start-arrow";
        arr.textContent = "▸";
        row.appendChild(arr);
      }
      if (it.onClick) {
        row.addEventListener("click", () => {
          it.onClick();
          if (onClose) onClose();
        });
      }
      list.appendChild(row);
    }
  }

  // Anchor positioning — desktop default is bottom-aligned with the
  // anchor's left edge (start button sits at the bottom of the screen,
  // menu opens upward). Consumers needing mobile (drop-down) positioning
  // override these styles after mount.
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    host.style.left = rect.left + "px";
    host.style.bottom = window.innerHeight - rect.top + "px";
  }

  // Outside-click → onClose. Deferred via setTimeout(0) so the same
  // pointerdown that opened the menu doesn't immediately close it. The
  // handler also exempts the anchor (its own click handler toggles the
  // menu) and any `.cb-start-submenu` / `.cb-context-menu` overlay the
  // consumer has mounted onto document.body. The consumer is free to
  // ignore this and wire its own outside-click handler with richer
  // exemptions (e.g. its submenuStack); the widget's handler is a
  // sensible default.
  let outsideHandler = null;
  if (onClose) {
    outsideHandler = (e) => {
      const t = /** @type {Node} */ (e.target);
      if (host.contains(t)) return;
      if (anchor && anchor.contains(t)) return;
      if (
        /** @type {HTMLElement} */ (t).closest?.(
          ".cb-start-submenu, .cb-context-menu",
        )
      )
        return;
      onClose();
    };
    setTimeout(() => {
      if (host.isConnected) {
        document.addEventListener("pointerdown", outsideHandler, true);
      }
    }, 0);
  }

  // Tear down the outside-click listener when the host is removed —
  // consumers that close the menu by removing it from the DOM (rather
  // than calling onClose first) shouldn't leak a global handler. Exposed
  // on the host as `_pcuiCleanup` so the consumer can also call it
  // explicitly during its own close path.
  /** @type {any} */ (host)._pcuiCleanup = () => {
    if (outsideHandler) {
      document.removeEventListener("pointerdown", outsideHandler, true);
      outsideHandler = null;
    }
  };

  // Open animation: if the caller passes `visible: true`, schedule the
  // class flip on the next frame so the CSS transition runs from the
  // pre-state. Consumers that want to toggle visibility imperatively
  // omit `visible` and call `host.classList.add("open")` themselves.
  if (visible) {
    requestAnimationFrame(() => {
      if (host.isConnected) host.classList.add("open");
    });
  }

  return host;
}
