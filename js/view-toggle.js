// Two-button segmented control — list/icons toggle shared by the file picker
// topbar and the Filer toolbar. The current mode carries `.is-selected`;
// consumers build the two `<button class="cb-view-toggle-btn">` children
// (px-bulletlist for list, px-grid-2x2 for icons).
//
// This module exists to OWN the CSS — neither caller wraps the toggle in a
// component, so this file's only export is the stylesheet builder its
// consumers adopt into their own shadow roots. The markup itself stays in the
// caller (file-picker.js / apps/filer/index.js) since it's bespoke per-host.

import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

const VIEW_TOGGLE_CSS = `
.cb-view-toggle {
  display: flex;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: rgb(var(--c-accent) / 0.06);
}
.cb-view-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  padding: 0;
  font: inherit;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: var(--cursor-pointer);
}
.cb-view-toggle-btn + .cb-view-toggle-btn {
  border-left: 1px solid rgb(var(--c-accent) / 0.35);
}
.cb-view-toggle-btn:hover { background: rgb(var(--c-accent) / 0.12); }
.cb-view-toggle-btn.is-selected {
  background: rgb(var(--c-accent) / 0.22);
  color: rgb(var(--c-accent) / 1);
}
.cb-view-toggle-btn .px-icon { font-size: 16px; }
`;

injectGlobalCss(VIEW_TOGGLE_CSS);

let _shadowSheet = null;
/**
 * Constructable stylesheet for shadow-root adoption. Filer + the file picker
 * pass this into mountWindow's `styles` so the toggle paints inside their
 * isolated shadow roots.
 * @returns {CSSStyleSheet | null}
 */
export function viewToggleSheet() {
  if (_shadowSheet) return _shadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(VIEW_TOGGLE_CSS);
  } catch {
    sheet.replace(VIEW_TOGGLE_CSS).catch(() => {});
  }
  _shadowSheet = sheet;
  return _shadowSheet;
}
