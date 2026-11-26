// The packaged app's own app provider. A standalone app has no /Apps volume to
// discover apps in: it registers what its package carries. A native manifest
// is registered as it is; a Wrench package's `.wap` is read from the package's
// resources (readAsset), both for its registry rows and at every launch.
import {
  registerAppProvider,
  registerProvidedApp,
  unregisterProvidedApp,
} from "../../../sdk/system/apps.ts";
import { parseProject } from "../../../sdk/wren/runtime/project-model.ts";
import { installedWrapRows } from "../../wrap-app-manifest.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";

/** Who registered the package's native apps. */
const PACKAGE_OWNER = "package";

/** Registers the package's provider; the returned function removes it. */
export function registerPackagedApps(
  pkg: AppPackage,
  readAsset: (path: string) => Promise<ArrayBuffer>,
): () => void {
  return registerAppProvider({
    id: "package",
    async start() {
      const registered: Array<[string, string]> = [];
      for (const [id, manifest] of Object.entries(pkg.catalog)) {
        registerProvidedApp(id, manifest, PACKAGE_OWNER);
        registered.push([id, PACKAGE_OWNER]);
      }
      for (const wap of pkg.bundledWaps) {
        const source = () => readAsset(wap.url).then((bytes) => new TextDecoder().decode(bytes));
        for (const [id, manifest] of installedWrapRows(
          wap.path,
          parseProject(await source()),
          source,
        )) {
          registerProvidedApp(id, manifest, wap.path);
          registered.push([id, wap.path]);
        }
      }
      return () => {
        for (const [id, owner] of registered.splice(0).reverse()) unregisterProvidedApp(id, owner);
      };
    },
  });
}
