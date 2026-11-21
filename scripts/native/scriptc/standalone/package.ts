import type { AppManifest } from "../../../../sdk/system/apps.ts";
import type { BundledWap } from "../../../../sdk/system/apps/internal/app-volumes.ts";

/** Build-selected application files mounted by the YoreOS session. Module
 * loaders stay in the catalog; launch requests carry only an application ID. */
export interface AppPackage {
  initialApp: string;
  catalog: Readonly<Record<string, AppManifest>>;
  bundledWaps: readonly BundledWap[];
}
