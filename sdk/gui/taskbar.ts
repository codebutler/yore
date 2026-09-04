// Toolkit-owned taskbar styles. Widget roots carry their base, state, edge,
// and mobile styling through fluent modifiers; this sheet contains only the
// page/media rules that cannot be expressed on one toolkit Widget.

import { styleSheet } from "./style-rule.ts";
import {
  adoptStyleSheetResources,
  createStyleSheetResource,
} from "../platform/renderer/stylesheets.ts";

let adopted = false;
let startMenuAdopted = false;

const TASKBAR_CSS = `
body.saver-active #yore-taskbar {
  display: none !important;
}

@media (max-width: 640px) {
  html:not(.mobile) #yore-quick-launch {
    max-width: 84px;
  }
}

@media (prefers-reduced-motion: reduce) {
  #yore-taskbar,
  #yore-taskbar * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}
`;

const START_MENU_CSS = `
@media (prefers-reduced-motion: reduce) {
  #yore-start-menu,
  #yore-start-menu * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}
`;
const TASKBAR_STYLES = createStyleSheetResource("taskbar", TASKBAR_CSS);
const START_MENU_STYLES = createStyleSheetResource("start-menu", START_MENU_CSS);

/**
 * Publishes the taskbar's page/media CSS as a renderer stylesheet resource.
 * Idempotent — safe to call from multiple import sites; only constructs and
 * pushes the sheet once.
 */
export function adoptTaskbarStyles(): void {
  if (adopted) return;
  adopted = true;
  const widgetStyles = styleSheet();
  adoptStyleSheetResources([widgetStyles, TASKBAR_STYLES]);
}

/** Publishes the Start menu's page/media CSS. Widget-local styles remain
 * owned by the retained Start menu tree. */
export function adoptStartMenuStyles(): void {
  if (startMenuAdopted) return;
  startMenuAdopted = true;
  adoptStyleSheetResources([START_MENU_STYLES]);
}
