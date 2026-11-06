// Project and imported UserControl units, without constructing a widget
// registry or importing its preview implementation.

import type { ResolvedLibraries } from "./libraries.ts";
import type { ProjectDoc } from "./project-model.ts";
import type { UserControlUnit } from "./controls/user-control.ts";

/** The UserControls a project's libraries export (F15.5), in the order the
 *  libraries were reached (its own imports first), under their `lib:` ids. */
export type LibraryControls = readonly UserControlUnit[];

export const NO_LIBRARY_CONTROLS: LibraryControls = [];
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
