import type { UiEnvironment } from "../../platform/ui-environment.ts";

/** Whether the user asked for less motion: animate nothing that only decorates.
 *  (It reads the selected host's preference; GUI code never selects a browser adapter.) */
export function prefersReducedMotion(environment: UiEnvironment): boolean {
  return environment.services.preferences.read().reducedMotion;
}
