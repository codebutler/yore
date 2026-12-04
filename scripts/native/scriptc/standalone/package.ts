import type { AppManifest } from "../../../../sdk/system/apps.ts";

/** The build-selected app a packaged session runs
 * (shell/platforms/macos-app/session.ts): a native manifest from the desktop
 * catalog, or a Wrench app's row read from the `.wap` the package carries
 * (`installedWrapRows`). Module loaders stay in the catalog; launch requests
 * carry only an application ID. */
export interface AppPackage {
  initialApp: string;
  catalog: Readonly<Record<string, AppManifest>>;
}
