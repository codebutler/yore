import type { AppManifest } from "../../../../sdk/system/apps.ts";
import type { BundledWap } from "../../../../sdk/system/apps/internal/app-volumes.ts";
import type { FileSystemHost } from "../../../../sdk/system/files/internal/files-binding.ts";
import type {
  PackagedRuntime,
  PackagedSessionOptions,
} from "../../../../shell/platforms/macos-app/session.ts";

/** The build-selected apps a packaged session registers itself
 * (shell/platforms/macos-app/apps.ts): native manifests from the catalog, and
 * Wrench packages whose `.wap` is read from the package's resources. Module
 * loaders stay in the catalog; launch requests carry only an application ID. */
export interface AppPackage {
  initialApp: string;
  catalog: Readonly<Record<string, AppManifest>>;
  bundledWaps: readonly BundledWap[];
  /** A Wrench package's full desktop runtime, named only by such a package
   *  so a native app's graph never carries it. */
  wrenchRuntime?: (
    pkg: AppPackage,
    files: FileSystemHost,
    readAsset: (path: string) => Promise<ArrayBuffer>,
    options: PackagedSessionOptions,
  ) => Promise<PackagedRuntime>;
}
