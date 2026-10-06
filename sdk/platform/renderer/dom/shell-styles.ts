// Renderer-owned document/media rules for semantic shell surfaces. Widget
// layout and paint remain in the widget tree; selectors and stylesheet
// adoption are private browser-renderer mechanics.

import { adoptStyleSheetResources, createStyleSheetResource } from "./stylesheets.ts";

const TASKBAR_STYLES = createStyleSheetResource(
  "taskbar",
  `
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

export function adoptTaskbarRendererStyles(): void {
  adoptOnce("taskbar", [TASKBAR_STYLES]);
}

export function adoptStartMenuRendererStyles(): void {
  adoptOnce("start-menu", [START_MENU_STYLES]);
}
