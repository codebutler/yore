/** Compatibility classes on ordinary div hosts. Remaining CSS and queries
 * use these until those rules move onto fluent widgets. */

export const WINDOW_BODY_HOST_CLASS = "yore-window-body";
export const WINDOW_BODY_HOST_SELECTOR = `.${WINDOW_BODY_HOST_CLASS}`;

export const WINDOW_FRAME_HOST_CLASS = {
  "window-close": "yore-close",
  "window-minimize": "yore-minimize",
  "window-maximize": "yore-maximize",
  "window-collapse": "yore-collapse",
  "window-resize": "yore-resize",
  "window-titlebar": "yore-titlebar",
  "window-title": "yore-title",
  "window-title-label": "yore-title-label",
} as const;

export type WindowFrameHostKind = keyof typeof WINDOW_FRAME_HOST_CLASS;

export const WINDOW_CONTROL_HOST_SELECTOR = [
  WINDOW_FRAME_HOST_CLASS["window-close"],
  WINDOW_FRAME_HOST_CLASS["window-minimize"],
  WINDOW_FRAME_HOST_CLASS["window-maximize"],
  WINDOW_FRAME_HOST_CLASS["window-collapse"],
]
  .map((name) => `.${name}`)
  .join(",");

export const SURFACE_HOST_CLASS = "yore-surface";
export const DESKTOP_HOST_CLASS = "yore-desktop";
export const DESKTOP_ICON_HOST_CLASS = "yore-desktop-icon";
export const TOOLBAR_HOST_CLASS = "yore-toolbar";
export const STATUSBAR_HOST_CLASS = "yore-statusbar";

export function windowFrameHostClass(kind: WindowFrameHostKind): string {
  return WINDOW_FRAME_HOST_CLASS[kind];
}
