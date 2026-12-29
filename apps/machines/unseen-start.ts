import type { VmHandle } from "./backends/backend-types.ts";

/**
 * Ends a machine whose window was closed while it started. A host that keeps
 * the state itself has already taken the saved one back (`persist`), so it is
 * saved again first. With the others, what is stored is as it was.
 */
export async function endUnseen(machine: Pick<VmHandle, "persist" | "destroy">): Promise<void> {
  try {
    await machine.persist?.();
  } catch (error) {
    console.error("[machines] the machine's state was not saved", error);
  } finally {
    await machine.destroy();
  }
}
