import { bindBrowserInput } from "../sdk/platform/renderer/browser-input-bootstrap.ts";

// Installed before meta tracking and the keyboard authority in either renderer.
export const browserInputContext: NonNullable<Parameters<typeof bindBrowserInput>[1]> = {};
export const releaseBrowserInput = bindBrowserInput(undefined, browserInputContext);
