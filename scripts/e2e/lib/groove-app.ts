import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/groove/index.ts";
/** Resolve only the maintained Groove factory and retain its receiver. */
export async function loadGrooveApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("groove");
  if (
    instance === null ||
    typeof instance !== "object" ||
    !("openFile" in instance) ||
    typeof instance.openFile !== "function"
  )
    throw new Error("The Groove registry entry has no openFile capability");
  // Trusted fixed registry/factory ABI, not a general JSON assertion.
  return instance as ReturnType<typeof create>;
}
