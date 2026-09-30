// The control types one project can use (F15): its registry. A form's
// controls are built, listed in Properties and Events, and offered in the
// Toolbox through this, never through a global list.

import type { ProjectDoc } from "../project-model.ts";
import { ControlRegistry } from "./registry.ts";
import { userControlType, type EmbedUserControl } from "./user-control.ts";

const registries = new WeakMap<ProjectDoc["userControls"], ControlRegistry>();

/** The project's registry: the Toolbox's controls and its UserControls
 *  (F15.5 adds its libraries'). One per UserControls list, so an edit that
 *  leaves them alone keeps the same registry. */
export function projectControls(project: Pick<ProjectDoc, "userControls">): ControlRegistry {
  let found = registries.get(project.userControls);
  if (!found) {
    found = withUserControls(project, null);
    registries.set(project.userControls, found);
  }
  return found;
}

/** The registry a run builds a form's controls with: its UserControls are
 *  embedded through `embed` (runtime.ts). */
export function runControls(
  project: Pick<ProjectDoc, "userControls">,
  embed: EmbedUserControl,
): ControlRegistry {
  return withUserControls(project, embed);
}

function withUserControls(
  project: Pick<ProjectDoc, "userControls">,
  embed: EmbedUserControl | null,
): ControlRegistry {
  const registry: ControlRegistry = new ControlRegistry(
    project.userControls.map((unit) => userControlType(unit, () => registry, embed)),
  );
  return registry;
}
