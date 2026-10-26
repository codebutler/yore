// The desktop's Customize Toolbar sheet host: `sdk/gui` cannot open a sheet,
// so the window system installs one at load
// (sdk/system/windows/toolkit-app.ts), the way it installs the dock float
// host. The `toolbar.customize` command uses it. One per desktop; none in a
// test, where the command does nothing.

import type { Window } from "./widgets/window.ts";

/** Opens the Customize Toolbar sheet on a window. */
export interface ToolbarCustomizeHost {
  /** Opens the sheet on `window`; resolves when it closes. */
  open(window: Window): Promise<void>;
}

let host: ToolbarCustomizeHost | null = null;

/** Install the desktop's Customize Toolbar host (the window system does, once). */
export function setToolbarCustomizeHost(value: ToolbarCustomizeHost | null): void {
  host = value;
}

/** The desktop's Customize Toolbar host, or null where there is no desktop. */
export function toolbarCustomizeHost(): ToolbarCustomizeHost | null {
  return host;
}
