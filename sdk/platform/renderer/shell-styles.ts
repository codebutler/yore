// Renderer-owned document/media rules for semantic shell surfaces. Widget
// layout and paint remain in the widget tree; selectors and stylesheet
// adoption are private browser-renderer mechanics.

import { adoptStyleSheetResources, createStyleSheetResource } from "./stylesheets.ts";

const DESKTOP_STYLES = createStyleSheetResource(
  "desktop-icons",
  `
.yore-desktop {
  display: block;
  position: fixed;
  inset: 0;
  z-index: var(--z-desktop);
  pointer-events: auto;
}
body.saver-active .yore-desktop { display: none; }
.yore-desktop-icon {
  position: absolute;
  width: 88px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px;
  pointer-events: auto;
  color: rgb(var(--c-fg) / 0.85);
  font-family: 'VT323', monospace;
  font-size: 13px;
  letter-spacing: 0.03em;
}
.yore-desktop-icon.dragging { opacity: 0.5; }
.yore-desktop-icon.drop-target {
  background: rgb(var(--c-accent) / 0.28);
  outline: 1px dashed rgb(var(--c-accent) / 0.8);
}
[data-yore-system="selection-marquee"],
[data-yore-system="desktop-drop-slot"] {
  position: absolute;
  z-index: 1;
  pointer-events: none;
  box-sizing: border-box;
  border: 1px dashed rgb(var(--c-accent) / 0.7);
  background: rgb(var(--c-accent) / 0.12);
}
[data-yore-system="desktop-drop-slots"] {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}
.yore-desktop-icon.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
}
body:has(.yore-window.active) .yore-desktop-icon.is-selected {
  background: rgb(var(--c-fg) / 0.08);
  outline-color: rgb(var(--c-fg) / 0.35);
}
.yore-desktop-glyph {
  --yore-glyph-size: 32px;
  --yore-glyph-icon: 28px;
  --yore-glyph-overlay: 14px;
}
`,
);

const TASKBAR_STYLES = createStyleSheetResource(
  "taskbar",
  `
body.saver-active #yore-taskbar { display: none !important; }
@media (max-width: 640px) {
  html:not(.mobile) #yore-quick-launch { max-width: 84px; }
}
@media (prefers-reduced-motion: reduce) {
  #yore-taskbar,
  #yore-taskbar * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}
`,
);

const START_MENU_STYLES = createStyleSheetResource(
  "start-menu",
  `
@media (prefers-reduced-motion: reduce) {
  #yore-start-menu,
  #yore-start-menu * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}
`,
);

const adopted = new Set<string>();

function adoptOnce(id: string, resources: Parameters<typeof adoptStyleSheetResources>[0]): void {
  if (adopted.has(id)) return;
  adopted.add(id);
  adoptStyleSheetResources(resources);
}

export function adoptDesktopRendererStyles(): void {
  adoptOnce("desktop", [DESKTOP_STYLES]);
}

export function adoptTaskbarRendererStyles(): void {
  adoptOnce("taskbar", [TASKBAR_STYLES]);
}

export function adoptStartMenuRendererStyles(): void {
  adoptOnce("start-menu", [START_MENU_STYLES]);
}
