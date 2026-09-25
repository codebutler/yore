import type { UiEnvironment } from "../../platform/ui-environment.ts";

/** Read the selected host's preference; GUI code never selects a browser adapter. */
export function prefersReducedMotion(environment: UiEnvironment): boolean {
  return environment.services.preferences.read().reducedMotion;
}
