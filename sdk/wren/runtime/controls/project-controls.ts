// The control types one project can use (F15): its registry. A form's
// controls are built, listed in Properties and Events, and offered in the
// Toolbox through this, never through a global list.

import type { ResolvedLibraries } from "../libraries.ts";
import type { ProjectDoc } from "../project-model.ts";
import { ControlRegistry } from "./registry.ts";
import { userControlType, type EmbedUserControl, type UserControlUnit } from "./user-control.ts";

/** The UserControls a project's libraries export (F15.5), in the order the
 *  libraries were reached (its own imports first), under their `lib:` ids. */
export type LibraryControls = readonly UserControlUnit[];

const NO_LIBRARY_CONTROLS: LibraryControls = [];
const libraryControlLists = new WeakMap<ResolvedLibraries, LibraryControls>();

/** Every UserControl `resolved`'s libraries export; one list per
 *  resolution, so a registry keyed on it lasts as long as the resolution. */
export function libraryControlsOf(resolved: ResolvedLibraries | null): LibraryControls {
  if (!resolved) return NO_LIBRARY_CONTROLS;
  let found = libraryControlLists.get(resolved);
  if (!found) {
    found = [...resolved.libraries.values()].flatMap((lib) => lib.controls);
    if (!found.length) found = NO_LIBRARY_CONTROLS;
    libraryControlLists.set(resolved, found);
  }
  return found;
}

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
  if (!found) byLibraries.set(libraries, (found = withUserControls(project, libraries, null)));
  return found;
}

/** The registry a run builds a form's controls with: its UserControls, its
 *  libraries' included, are embedded through `embed` (runtime.ts). */
export function runControls(
  project: Pick<ProjectDoc, "userControls">,
  embed: EmbedUserControl,
  libraries: LibraryControls = NO_LIBRARY_CONTROLS,
): ControlRegistry {
  return withUserControls(project, libraries, embed);
}

/** The UserControls a registry offers: the project's, then each library's
 *  whose name is not taken yet. */
export function registryUserControls(
  project: Pick<ProjectDoc, "userControls">,
  libraries: LibraryControls,
): UserControlUnit[] {
  const out: UserControlUnit[] = [...project.userControls];
  const names = new Set(out.map((u) => u.doc.form.name));
  for (const u of libraries) {
    if (names.has(u.doc.form.name)) continue;
    names.add(u.doc.form.name);
    out.push(u);
  }
  return out;
}

function withUserControls(
  project: Pick<ProjectDoc, "userControls">,
  libraries: LibraryControls,
  embed: EmbedUserControl | null,
): ControlRegistry {
  const registry: ControlRegistry = new ControlRegistry(
    registryUserControls(project, libraries).map((unit) =>
      userControlType(unit, () => registry, embed),
    ),
  );
  return registry;
}
