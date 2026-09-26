import type { Window as SemanticWindow } from "../../../gui/toolkit.ts";
import type { AppProcessScope } from "../../apps/internal/app-registry-types.ts";
import type { WindowManifest } from "./browser-window-mounts.ts";

export class WindowMountOwnershipStaleError extends Error {
  constructor(appId: string) {
    super(`Window mount ownership for ${appId} is stale`);
    this.name = "WindowMountOwnershipStaleError";
  }
}

export interface ProcessOwnedWindowMounts {
  mountWindowOwned(
    manifest: WindowManifest,
    processScope: AppProcessScope | null,
  ): Promise<SemanticWindow>;
}

/** Capture exact record ownership synchronously, before the browser-only mount
 * module is loaded. A kill/relaunch during that lazy import cannot silently
 * attribute the old instance's request to the replacement record. */
export function createLazyWindowMountBridge(
  captureProcessScope: (appId: string) => AppProcessScope | null,
  loadMounts: () => Promise<ProcessOwnedWindowMounts>,
): (manifest: WindowManifest) => Promise<SemanticWindow> {
  return async (manifest) => {
    const processScope = captureProcessScope(manifest.app);
    const mounts = await loadMounts();
    if (processScope && (!processScope.current() || processScope.appId !== manifest.app)) {
      throw new WindowMountOwnershipStaleError(manifest.app);
    }
    return mounts.mountWindowOwned(manifest, processScope);
  };
}
