import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/mail/index.ts";
/** Resolve only the maintained Mail factory and retain its receiver. */
export async function loadMailApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("mail");
  if (
    instance === null ||
    typeof instance !== "object" ||
    !("show" in instance) ||
    typeof instance.show !== "function"
  )
    throw new Error("The Mail registry entry has no show capability");
  // Trusted fixed registry/factory ABI, not a general JSON assertion.
  return instance as ReturnType<typeof create>;
}
