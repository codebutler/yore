// Wrap selected roots without flattening their subtrees. Geometry supplied by
// the designer includes measured positions inside existing flowing boxes.
import {
  absoluteRect,
  addControl,
  isLocked,
  parentMap,
  type FormDoc,
  type Rect,
} from "../../sdk/wren/runtime/form-model.ts";

export type BoxDirection = "row" | "column";
export type MeasuredControl = (id: string) => Partial<Rect> | null;

export function wrapControls(
  doc: FormDoc,
  ids: readonly string[],
  direction: BoxDirection,
  measured?: MeasuredControl,
): { doc: FormDoc; id: string } | null {
  const wanted = new Set(ids);
  const parents = parentMap(doc.controls);
  const ancestors = (id: string): string[] => {
    const result: string[] = [];
    for (let p = parents.get(id); p; p = parents.get(p)) result.push(p);
    return result;
  };
  const roots = doc.controls.filter(
    (c) => wanted.has(c.id) && !ancestors(c.id).some((id) => wanted.has(id)),
  );
  if (!roots.length || roots.some((c) => isLocked(doc, c))) return null;
  // Stay in the nearest shared container, including its slot when all roots
  // belong to that slot. Different slots wrap outside the slotted container.
  let parent = ancestors(roots[0].id).find((p) => roots.every((c) => ancestors(c.id).includes(p)));
  let slot: string | undefined;
  while (parent) {
    const branch = (id: string): string => {
      while (parents.get(id) !== parent) {
        const next = parents.get(id);
        if (next == null) throw new Error(`Control ${id} has no branch in its shared container`);
        id = next;
      }
      return id;
    };
    const slots = roots.map((c) => {
      const root = doc.controls.find((r) => r.id === branch(c.id));
      if (!root) throw new Error(`Selected control ${c.id} has no shared-container branch`);
      return root.slot;
    });
    if (slots.every((s) => s === slots[0])) {
      slot = slots[0];
      break;
    }
    parent = parents.get(parent) ?? undefined;
  }
  const geometry = {
    ...doc,
    controls: doc.controls.map((c) => ({ ...c, ...measured?.(c.id) })),
  };
  const placed = roots.map((control) => {
    const rect = absoluteRect(geometry, control.id);
    if (!rect) throw new Error(`Selected control ${control.id} has no measured rectangle`);
    return { control, rect };
  });
  const horizontal = direction === "row";
  placed.sort((a, b) =>
    horizontal
      ? a.rect.x - b.rect.x || a.rect.y - b.rect.y
      : a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );
  const x = Math.min(...placed.map((c) => c.rect.x));
  const y = Math.min(...placed.map((c) => c.rect.y));
  const gaps = placed.slice(1).map((c, i) => {
    const previous = placed[i].rect;
    return horizontal
      ? c.rect.x - previous.x - previous.width
      : c.rect.y - previous.y - previous.height;
  });
  const gap = gaps.length ? Math.max(0, Math.min(...gaps)) : 0;
  const width = horizontal
    ? placed.reduce((sum, c) => sum + c.rect.width, gap * (placed.length - 1))
    : Math.max(...placed.map((c) => c.rect.width));
  const height = horizontal
    ? Math.max(...placed.map((c) => c.rect.height))
    : placed.reduce((sum, c) => sum + c.rect.height, gap * (placed.length - 1));
  const origin = parent ? absoluteRect(geometry, parent) : null;
  const added = addControl(doc, "Box", {
    parent,
    slot,
    rect: { x: x - (origin?.x ?? 0), y: y - (origin?.y ?? 0), width, height },
  });
  const box = {
    ...added.control,
    tabIndex: Math.min(...roots.map((c) => c.tabIndex)),
    props: { ...added.control.props, flow: direction, gap, padding: 0, items: "start" },
  };
  const moving = new Set(roots.map((c) => c.id));
  const children = placed.map(({ control, rect }) => {
    const { slot: _slot, ...rest } = control;
    return { ...rest, parent: box.id, x: 0, y: 0, width: rect.width, height: rect.height };
  });
  // Replace the first selected root in z/flow order with the new subtree.
  const controls = doc.controls.flatMap((c) =>
    c.id === roots[0].id ? [box, ...children] : moving.has(c.id) ? [] : [c],
  );
  return { doc: { ...doc, controls }, id: box.id };
}
