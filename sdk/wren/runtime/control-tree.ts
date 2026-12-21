// A form's controls as a tree: which container each one sits in, and a
// container's slots. Pure, no DOM/VFS at load; a leaf the form model and a
// form's emitted controls (control-source.ts) both read, so neither drags
// the other in.

import { controlShape } from "./controls/catalog.ts";
import type { ControlSpec } from "./form-model.ts";
import { templateColumns } from "./repeater-model.ts";

/** Whether controls of this type can hold others. A type only the project
 *  knows (a UserControl) may: the controls that name it as their parent
 *  were placed there by a designer that asked the project's registry. */
export function isContainerType(type: string): boolean {
  const shape = controlShape(type);
  return shape.container || shape.open === true;
}

/** Each control's container id, or null for the form: a parent that is
 *  missing, not a container, itself, or part of a cycle is the form. */
export function parentMap(controls: readonly ControlSpec[]): Map<string, string | null> {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const parent = new Map<string, string | null>();
  for (const c of controls) {
    const up = c.parent === undefined ? undefined : byId.get(c.parent);
    parent.set(c.id, up && up.id !== c.id && isContainerType(up.type) ? up.id : null);
  }
  liftCycles(controls, parent);
  return parent;
}

/** A container's slots now: its named ones, one per value of its slot
 *  list (a TabbedPane's tabs, from its Tabs row), and one per template
 *  column (`@wren-cells`: a table's designed cells, by column id). */
export function slotNames(container: ControlSpec): string[] {
  const shape = controlShape(container.type);
  const fixed = [...shape.slots.map((s) => s.name), ...templateColumns(container)];
  if (shape.slotList) {
    const value = container.props[shape.slotList];
    return [
      ...fixed,
      ...(typeof value === "string" ? value.split("\n").filter((name) => name !== "") : []),
    ];
  }
  return fixed;
}

export function liftCycles(
  controls: readonly ControlSpec[],
  parent: Map<string, string | null>,
): void {
  for (const control of controls) {
    const seen = new Set<string>([control.id]);
    let cursor = parent.get(control.id) ?? null;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        parent.set(control.id, null);
        break;
      }
      seen.add(cursor);
      cursor = parent.get(cursor) ?? null;
    }
  }
}
