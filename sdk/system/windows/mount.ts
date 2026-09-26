// Browser compatibility surface. The implementation and all cache state are
// owned by the one explicitly constructed desktop composition; this module
// contains no environment selection or second mount path.

import type { Window as SemanticWindow } from "../../gui/toolkit.ts";
import type { AppProcessScope } from "../apps/internal/app-registry-types.ts";
import { desktopUi } from "../../../shell/bootstrap-ui.ts";
import type { WindowManifest } from "./internal/browser-window-mounts.ts";

export type { WindowManifest } from "./internal/browser-window-mounts.ts";
export { setWindowIcon } from "./internal/browser-window-mounts.ts";

export function mountWindow(manifest: WindowManifest): Promise<SemanticWindow> {
  const processScope = desktopUi.apps.captureProcessScope(manifest.app);
  return mountWindowOwned(manifest, processScope);
}

/** Internal bridge for gui-app's pre-import exact-record capture. */
export function mountWindowOwned(
  manifest: WindowManifest,
  processScope: AppProcessScope | null,
): Promise<SemanticWindow> {
  return desktopUi.windowMounts.mountWindow(manifest, processScope);
}

export function getInstanceWindow(
  appId: string,
  instanceKey?: string | number | null,
): SemanticWindow | null {
  return desktopUi.windowMounts.getInstanceWindow(appId, instanceKey);
}

export function getSingletonWindow(appId: string): SemanticWindow | null {
  return desktopUi.windowMounts.getSingletonWindow(appId);
}

export function clearInstanceCache(appId: string, instanceKey?: string | number | null): void {
  desktopUi.windowMounts.clearInstanceCache(appId, instanceKey);
}

export function getAllInstanceWindows(appId: string): SemanticWindow[] {
  return desktopUi.windowMounts.getAllInstanceWindows(appId);
}

/** Complete deferred launch reveals once desktop typography is ready. */
export function revealFontReadyWindows(): void {
  desktopUi.windowMounts.revealFontReadyWindows();
}
