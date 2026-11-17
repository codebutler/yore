// Desktop app sources are composed here. Boot prepares their files, then
// registers what each provider reads from the filesystem.
import { registerAppProvider } from "../sdk/system/apps.ts";
import { seedShippedWraps } from "./wrap-app-provider.ts";
import { startInstalledApps } from "./installed-apps.ts";

import type { BundledWap } from "../sdk/system/apps/internal/app-volumes.ts";

export function registerDesktopAppProviders(bundledWaps: readonly BundledWap[]): () => void {
  const stops: Array<() => void> = [];
  try {
    stops.push(
      registerAppProvider({
        id: "installed",
        prepare: () => seedShippedWraps(bundledWaps),
        start: startInstalledApps,
      }),
    );
    stops.push(
      registerAppProvider({
        id: "droplet",
        start: (): Promise<() => Promise<void>> =>
          import("../sdk/wren/droplets.ts").then(({ restoreDroplets }) => restoreDroplets()),
      }),
    );
  } catch (error) {
    for (const stop of stops.reverse()) stop();
    throw error;
  }
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
