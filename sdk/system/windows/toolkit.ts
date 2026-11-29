// Renderer-neutral single-window toolkit lifecycle. Unlike toolkit-app.ts's
// instance/document bridge, this entry does not import desktop composition.
// The host supplies process-scoped windows; show/hide/quit and development
// adoption run the very same lifecycle used on the full desktop.
export { toolkitApp } from "./internal/toolkit-app.ts";
export type { ToolkitAppDevelopment, ToolkitAppHooks } from "./internal/toolkit-app.ts";
export type {
  ToolkitAppContext,
  ToolkitAppWindowContext,
  ToolkitWindowManifest,
  ToolkitWindowOpts,
} from "./toolkit-context.ts";
