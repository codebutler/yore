// Frozen #950 public-API debt ledger.
//
// This file deliberately contains names and import facts, not numeric
// ceilings.  A finding is allowed only while its exact identity remains in
// one of these sets.  Removing a finding therefore needs no ledger churn;
// introducing a new name, signature category, or direct implementation import
// fails the gate immediately.

/** Logic-heavy class implementations that still live in the public index. */
export const ALLOWED_LEGACY_TOOLKIT_CLASS_DECLARATIONS = new Set([
  "Widget",
  "Box",
  "Window",
  "SplitView",
]);

/** Legacy class bindings still imported from the canonical toolkit index. */
export const ALLOWED_LEGACY_TOOLKIT_IMPORTS = new Set([
  "js/app-mount.ts|Widget=GuiWidget",
  "js/apps/burst/burst-window.ts|Box=Box",
  "js/apps/burst/panels.ts|Box=Box",
  "js/apps/burst/panels.ts|Widget=Widget",
  "js/apps/burst/view.ts|Window=Window",
  "js/apps/burst/view.ts|Box=Box",
  "js/apps/burst/view.ts|SplitView=SplitView",
  "js/apps/filer/view.ts|Window=Window",
  "js/apps/filer/view.ts|Box=Box",
  "js/apps/filer/view.ts|SplitView=SplitView",
  "js/apps/sheet/sheet-window.ts|Box=Box",
  "js/apps/sheet/view.ts|Window=Window",
  "js/apps/sheet/view.ts|Box=Box",
  "js/apps/slide/slide-window.ts|Box=Box",
  "js/apps/slide/view.ts|Window=Window",
  "js/apps/slide/view.ts|Box=Box",
  "js/apps/terminal/terminal-window.ts|Box=Box",
  "js/apps/terminal/view.ts|Window=Window",
  "js/apps/terminal/view.ts|Box=Box",
  "js/apps/terminal/view.ts|Widget=Widget",
  "js/apps/wine/engines/boxed/boxed-driver.ts|Box=Box",
  "js/apps/wine/view.ts|Box=Box",
  "js/apps/wine/view.ts|Window=Window",
  "js/apps/wine/wine-worker-shell.ts|Box=Box",
  "js/folder-view.ts|Box=Box",
  "js/gui-app.ts|Box=Box",
  "js/gui-app.ts|Widget=Widget",
  "js/taskbar/context-menu.ts|Widget=Widget",
  "js/taskbar/edge.ts|Widget=Widget",
  "js/taskbar/index.ts|Box=Box",
  "js/taskbar/index.ts|Widget=Widget",
  "js/taskbar/quick-launch.ts|Box=Box",
  "js/taskbar/start-menu.ts|Box=Box",
  "js/taskbar/start-menu.ts|Widget=Widget",
  "js/taskbar/task-buttons.ts|Box=Box",
  "js/taskbar/task-buttons.ts|Widget=Widget",
  "js/taskbar/task-preview.ts|Widget=Widget",
  "js/taskbar/tray.ts|Box=Box",
  "js/taskbar/volume.ts|Box=Box",
  "js/taskbar/volume.ts|Widget=Widget",
  "sdk/gui/menu.ts|Box=Box",
  "sdk/gui/menu.ts|Widget=Widget",
  "sdk/gui/window-surface.ts|Box=Box",
  "sdk/gui/window-surface.ts|Widget=Widget",
  "sdk/platform/native-canvas-widget.ts|Widget=Widget",
]);

/** Current widget implementation names still exposed by toolkit.ts. */
export const ALLOWED_R_EXPORTS = new Set(["RBox", "RSplitView", "RWidget", "RWindow"]);

/** Current prefixed color/layout helper exports. */
export const ALLOWED_R_HELPER_EXPORTS = new Set();

/** Current exported functions whose names still expose the retained model. */
export const ALLOWED_RETAINED_EXPORTS = new Set(["bindRetained", "retainedEach"]);

/**
 * Public signature findings are keyed as export|location|category|name.
 * `location` identifies a public member/parameter rather than a source line,
 * so unrelated edits do not churn the ledger.
 */
export const ALLOWED_PUBLIC_SIGNATURE_FINDINGS = new Set([
  "setTooltipProvider|parameter0|dom|HTMLElement",
  "Widget|__deprecated_el/type|dom|HTMLElement",
  "Widget|attachPlatform/parameter0|dom|HTMLElement",
  "Widget|clickInfo/parameter0|dom|Event",
  "Widget|mountRetainedRoot/name|retained|mountRetainedRoot",
  "Widget|node/type|dom|HTMLElement",
  "WindowChrome|declaration|retained|mountRetained",
]);

/**
 * Direct application imports of implementation files. The key is
 * source-file|module-specifier and values are imported=local bindings. This
 * catches a new binding in an already-known module as well as a new path.
 */
export const ALLOWED_APP_IMPLEMENTATION_IMPORTS = new Map([]);
