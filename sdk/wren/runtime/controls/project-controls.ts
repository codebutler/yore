// The control types one project can use (F15): its registry. A form's
// controls are built, listed in Properties and Events, and offered in the
// Toolbox through this, never through a global list.

import type { ProjectDoc } from "../project-model.ts";
import { ControlRegistry } from "./registry.ts";
import { userControlType } from "./user-control.ts";
import {
  NO_LIBRARY_CONTROLS,
  registryUserControls,
  type LibraryControls,
} from "../program-units.ts";
export { libraryControlsOf, registryUserControls, type LibraryControls } from "../program-units.ts";

const registries = new WeakMap<
  ProjectDoc["userControls"],
  WeakMap<LibraryControls, ControlRegistry>
>();

/** The project's registry: the Toolbox's controls, its UserControls, then
 *  its libraries' (a name the project already uses, or an earlier library,
 *  keeps its first). One per UserControls list and library list, so an edit
 *  that leaves them alone keeps the same registry. */
export function projectControls(
  project: Pick<ProjectDoc, "userControls">,
  libraries: LibraryControls = NO_LIBRARY_CONTROLS,
): ControlRegistry {
  let byLibraries = registries.get(project.userControls);
  if (!byLibraries) registries.set(project.userControls, (byLibraries = new WeakMap()));
  let found = byLibraries.get(libraries);
  if (!found) byLibraries.set(libraries, (found = withUserControls(project, libraries)));
  return found;
}

function withUserControls(
  project: Pick<ProjectDoc, "userControls">,
  libraries: LibraryControls,
): ControlRegistry {
  const registry: ControlRegistry = new ControlRegistry(
    registryUserControls(project, libraries).map((unit) => userControlType(unit, () => registry)),
  );
  return registry;
}
