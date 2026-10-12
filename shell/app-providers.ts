// Desktop app sources are composed here. Boot prepares their files, then
// registers what each provider reads from the filesystem.
import { registerAppProvider } from "../sdk/system/apps.ts";
import { NATIVE_APP_PROVIDER } from "./app-table.ts";
import { WRAP_APP_PROVIDER } from "./wrap-app-provider.ts";

export function registerDesktopAppProviders(): () => void {
  const stops = [
    registerAppProvider(NATIVE_APP_PROVIDER),
    registerAppProvider({
      id: "droplet",
      start: () =>
        import("../sdk/wren/droplets.ts").then(({ restoreDroplets }) => restoreDroplets()),
    }),
    registerAppProvider(WRAP_APP_PROVIDER),
  ];
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
