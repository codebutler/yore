import { loadAppModule } from "../../../sdk/system/apps.ts";
import type { create } from "../../../apps/linux/index.ts";

/** The registry's fixed `linux` entry is created by apps/linux/index.ts:create.
 * This is the trusted executable factory ABI, not a schema for external JSON.
 * Keep the actual instance so method calls retain their original receiver. */
export async function loadLinuxApp(): Promise<ReturnType<typeof create>> {
  const instance: unknown = await loadAppModule("linux");
  if (instance === null || typeof instance !== "object")
    throw new Error("The Linux app registry entry is not an instance");
  for (const name of [
    "openConsole",
    "shutDownLinux",
    "resetLinux",
    "rollbackLinux",
    "openTrayMenu",
  ]) {
    const method: unknown = Reflect.get(instance, name);
    if (typeof method !== "function") throw new Error(`The Linux app has no ${name} method`);
  }
  // The fixed registry entry uses the maintained factory above; the checks
  // detect a stale loaded app ABI without replacing or rebinding its methods.
  return instance as ReturnType<typeof create>;
}
