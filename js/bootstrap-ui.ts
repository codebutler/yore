// The desktop entry point chooses its renderer before launching any UI.
// Library imports cannot install or replace the desktop's environment.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { desktopRoot } from "../sdk/platform/window.ts";
import { browserAppRuntime } from "./app-registry.ts";
import { createBrowserWindowMounts } from "./browser-window-mounts.ts";
import { createDesktopUiDisposer } from "./desktop-ui-disposal.ts";
import { installDesktopEnvironment } from "./ui-environment.ts";
import { loadGeom, saveGeom } from "./window-geom-store.ts";
import {
  desktopWindows,
  disposeBrowserDesktopWindows,
} from "./window-manager/browser-desktop-window-system.ts";

const host = bootstrapDomUi();
const uninstall = installDesktopEnvironment(host.environment);
const windowMounts = createBrowserWindowMounts({
  environment: host.environment,
  windowSystem: desktopWindows,
  geometry: { load: loadGeom, save: saveGeom },
  desktopRoot,
});
const disposeDesktopUi = createDesktopUiDisposer({
  disposeApplications: browserAppRuntime.dispose,
  disposeWindowMounts: windowMounts.dispose,
  disposeWindowSystem: disposeBrowserDesktopWindows,
  uninstallEnvironment: uninstall,
  disposeHost: host.dispose,
});
export const desktopUi = {
  environment: host.environment,
  apps: browserAppRuntime,
  windows: desktopWindows,
  windowMounts,
  dispose: disposeDesktopUi,
};
