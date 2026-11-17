import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/text/index.ts";

/** The fixed Text registry entry is the maintained Text factory instance.
 * Validate the executable capability and retain its receiver. */
export async function loadTextApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("text");
  if (
    instance === null ||
    typeof instance !== "object" ||
    !("newDoc" in instance) ||
    typeof instance.newDoc !== "function"
  )
    throw new Error("The Text registry entry has no newDoc capability");
  // This assertion describes the fixed registry/factory ABI, not external JSON.
  return instance as ReturnType<typeof create>;
}
