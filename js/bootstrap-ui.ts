// The desktop entry point chooses its renderer before launching any UI.
// Library imports cannot install or replace the desktop's environment.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { installDesktopEnvironment } from "./ui-environment.ts";
import { disposeBrowserDesktopWindows } from "./window-manager/browser-desktop-window-system.ts";

const host = bootstrapDomUi();
const uninstall = installDesktopEnvironment(host.environment);
let disposed = false;
export const desktopUi = {
  environment: host.environment,
  dispose() {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const teardown of [disposeBrowserDesktopWindows, uninstall, host.dispose]) {
      try {
        teardown();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Desktop UI disposal failed");
  },
};
