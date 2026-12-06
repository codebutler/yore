import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/berrrywine/index.ts";

/** The fixed Wine registry entry is the maintained factory instance; checking
 * its executable capability preserves the actual object and receiver. */
export async function loadWineApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("berrrywine");
  if (
    instance === null ||
    typeof instance !== "object" ||
    !("openExe" in instance) ||
    typeof instance.openExe !== "function"
  )
    throw new Error("The Wine registry entry has no openExe capability");
  // Trusted fixed registry/factory ABI; this does not type arbitrary JSON.
  return instance as ReturnType<typeof create>;
}
