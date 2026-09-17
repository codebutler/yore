// The desktop entry point chooses its renderer before launching any UI.
// Library imports cannot install or replace the desktop's environment.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { installDesktopEnvironment } from "./ui-environment.ts";

const host = bootstrapDomUi();
const uninstall = installDesktopEnvironment(host.environment);
export const desktopUi = {
  environment: host.environment,
  dispose() {
    uninstall();
    host.dispose();
  },
};
