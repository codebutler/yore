import type { AppManifest } from "../../../../sdk/system/apps.ts";
import type { BundledWap } from "../../../../sdk/system/apps/internal/app-volumes.ts";

/** The build-selected apps a packaged session registers itself
 * (shell/platforms/macos-app/apps.ts): native manifests from the catalog, and
 * Wrench packages whose `.wap` is read from the package's resources. Module
 * loaders stay in the catalog; launch requests carry only an application ID. */
export interface AppPackage {
  initialApp: string;
  catalog: Readonly<Record<string, AppManifest>>;
  bundledWaps: readonly BundledWap[];
}
