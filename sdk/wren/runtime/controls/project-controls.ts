// The control types one project can use (F15): its registry. A form's
// controls are built, listed in Properties and Events, and offered in the
// Toolbox through this, never through a global list.

import type { ProjectDoc } from "../project-model.ts";
import { BUILTIN_CONTROLS, type ControlRegistry } from "./registry.ts";

/** The project's registry: the Toolbox's controls (F15.2 adds the
 *  project's UserControls, F15.5 its libraries'). */
export function projectControls(_project: Pick<ProjectDoc, "forms">): ControlRegistry {
  return BUILTIN_CONTROLS;
}
