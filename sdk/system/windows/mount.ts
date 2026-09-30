// Browser compatibility surface. The implementation and all cache state are
// owned by the one explicitly constructed desktop composition; this module
// contains no environment selection or second mount path.

import type { Window as SemanticWindow } from "../../gui/toolkit.ts";
import type { AppProcessScope } from "../apps/internal/app-registry-types.ts";
import { captureProcessScope } from "../apps.ts";
import type { BrowserWindowMounts } from "./internal/browser-window-mounts.ts";
let mountedOwner: BrowserWindowMounts | null = null;
export function bindWindowMounts(owner: BrowserWindowMounts): () => void {
  if (mountedOwner) throw new Error("Window mounts already bound");
  mountedOwner = owner;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (mountedOwner === owner) mountedOwner = null;
  };
}
function mounts(): BrowserWindowMounts {
  if (!mountedOwner) throw new Error("Window mounts have not been composed");
  return mountedOwner;
}
import type { WindowManifest } from "./internal/browser-window-mounts.ts";

export type { WindowManifest } from "./internal/browser-window-mounts.ts";
export { setWindowIcon } from "./internal/browser-window-mounts.ts";

export function mountWindow(manifest: WindowManifest): Promise<SemanticWindow> {
  const processScope = captureProcessScope(manifest.app);
  return mountWindowOwned(manifest, processScope);
}

/** Internal bridge for gui-app's pre-import exact-record capture. */
export function mountWindowOwned(
  manifest: WindowManifest,
  processScope: AppProcessScope | null,
): Promise<SemanticWindow> {
  return mounts().mountWindow(manifest, processScope);
}

export function getInstanceWindow(
  appId: string,
  instanceKey?: string | number | null,
): SemanticWindow | null {
  return mounts().getInstanceWindow(appId, instanceKey);
}

export function getSingletonWindow(appId: string): SemanticWindow | null {
  return mounts().getSingletonWindow(appId);
}

export function clearInstanceCache(appId: string, instanceKey?: string | number | null): void {
  mounts().clearInstanceCache(appId, instanceKey);
}

export function getAllInstanceWindows(appId: string): SemanticWindow[] {
  return mounts().getAllInstanceWindows(appId);
}

/** Complete deferred launch reveals once desktop typography is ready. */
export function revealFontReadyWindows(): void {
  mounts().revealFontReadyWindows();
}
