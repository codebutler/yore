import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/installer/index.ts";

/** Resolve only the maintained Installer factory and preserve its receiver. */
export async function loadInstallerApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("installer");
  if (
    instance === null ||
    typeof instance !== "object" ||
    !("installerUI" in instance) ||
    typeof instance.installerUI !== "function"
  )
    throw new Error("The Installer registry entry has no installerUI capability");
  // Trusted fixed registry/factory ABI, not a general JSON assertion.
  return instance as ReturnType<typeof create>;
}
