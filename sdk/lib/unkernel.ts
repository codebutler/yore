import { getProvider } from "../system/vnet/internal/wan/providers.ts";
import { loadWanPrefs } from "../system/vnet/wan/config.ts";
export { openKernelConsole } from "../platform/vendors/unkernel/console.ts";
export type { FolderQuery, SurfaceEvent } from "../platform/vendors/unkernel/console.ts";
export { waylandWindowHost } from "./linux/internal/wayland-window-host.ts";

// The SDK's worker accepts a serializable Wisp v1 URL. It has no field
// for Yore's v2 authentication or its existing multiplexed socket.
export async function guestWispEndpoint() {
  const prefs = loadWanPrefs();
  const provider = getProvider(prefs.provider);
  if (!prefs.enabled || !provider || provider.requiresAuth) return;
  const endpoint = await provider.resolve(undefined, { custom: prefs.custom });
  return endpoint.wispVersion === 1 ? endpoint.url : undefined;
}
