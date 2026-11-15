import { requiredItem } from "../../std/array.ts";
// A form's commands as a tree — pure, no DOM, and a leaf (it imports only
// types), so the prelude's emitter can read it without the import cycle the
// form model would bring.

import type { CommandSpec } from "./form-model.ts";

/** Each command's parent id, or null (the top level): a parent that is
 *  missing, the command itself, or part of a cycle is the top level — as a
 *  control's container is (parentMap). */
export function commandParents(commands: readonly CommandSpec[]): Map<string, string | null> {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const parent = new Map<string, string | null>();
  for (const m of commands) {
    const up = m.parent === undefined ? undefined : byId.get(m.parent);
    parent.set(m.id, up && up.id !== m.id ? up.id : null);
  }
  for (const m of commands) {
    const seen = new Set<string>([m.id]);
    for (let at = parent.get(m.id) ?? null; at !== null; at = parent.get(at) ?? null) {
      if (seen.has(at)) {
        parent.set(m.id, null);
        break;
      }
      seen.add(at);
    }
  }
  return parent;
}

/** The commands of `parent`'s submenu (null = the top level), in order. */
export function commandChildren(
  commands: readonly CommandSpec[],
  parent: string | null,
): CommandSpec[] {
  const up = commandParents(commands);
  return commands.filter((c) => (up.get(c.id) ?? null) === parent);
}

/** The entries with no separator first, last or after another. */
export function tidySeparators<T>(entries: readonly T[], isSeparator: (entry: T) => boolean): T[] {
  const out: T[] = [];
  for (const entry of entries) {
    if (isSeparator(entry) && (out.length === 0 || isSeparator(requiredItem(out, out.length - 1))))
      continue;
    out.push(entry);
  }
  while (out.length && isSeparator(requiredItem(out, out.length - 1))) out.pop();
  return out;
}
