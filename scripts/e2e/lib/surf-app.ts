import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/surf/index.ts";

/** The fixed Surf registry entry is the maintained factory instance. */
export async function loadSurfApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("surf");
  if (
    instance === null ||
    typeof instance !== "object" ||
    !("show" in instance) ||
    typeof instance.show !== "function" ||
    !("open" in instance) ||
    typeof instance.open !== "function"
  )
    throw new Error("The Surf registry entry has no show/open capabilities");
  // Trusted fixed registry/factory ABI; this does not type arbitrary JSON.
  return instance as ReturnType<typeof create>;
}
