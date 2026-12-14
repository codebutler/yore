// Designer clipboard — pure, bun-tested. Copy snapshots the selected controls
// (in z-order) into a self-contained payload; paste appends fresh copies on
// top with new ids, names that do not collide, and — when a copy would land
// exactly on a control it duplicates — an offset of one grid step, measured
// after clamping, so the paste is visible. The payload holds plain
// ControlSpecs, so it can move between two open projects (the app keeps ONE
// clipboard for all its windows). A container is copied with everything
// inside it; a paste lands in the selected container, or on the form.

import {
  GRID,
  applyRects,
  newControlId,
  nextName,
  settleExclusive,
  validateControlName,
  withDescendants,
  type ControlSpec,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";

export interface ClipboardPayload {
  readonly kind: "wrench-controls";
  readonly controls: readonly ControlSpec[];
}

/** The selected controls and everything inside them, in z-order; null when
 *  nothing is selected. */
export function copyControls(doc: WindowDoc, ids: readonly string[]): ClipboardPayload | null {
  const wanted = new Set(withDescendants(doc.controls, ids));
  const controls = doc.controls.filter((c) => wanted.has(c.id));
  return controls.length ? { kind: "wrench-controls", controls } : null;
}

/** A pasted control keeps its name when the form can take it; otherwise
 *  it takes the type's next ordinal (`button1` → `button2`). `doc` holds
 *  the controls pasted before it, so one paste never reuses a name twice. */
export function pasteName(control: Pick<ControlSpec, "name" | "type">, doc: WindowDoc): string {
  if (validateControlName(doc, control.name) === null) return control.name;
  return nextName(control.type, doc);
}

function coincides(a: ControlSpec, b: ControlSpec): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function rectKey(controls: readonly ControlSpec[]): string {
  return controls
    .map((c) => `${String(c.x)},${String(c.y)},${String(c.width)},${String(c.height)}`)
    .join(";");
}

/** Where these drafts land after the form clamps them. Draft ids must not
 *  collide with controls already on the form. */
function clampDrafts(doc: WindowDoc, drafts: readonly ControlSpec[]): ControlSpec[] {
  const next = applyRects({ ...doc, controls: [...doc.controls, ...drafts] }, drafts);
  const byId = new Map(next.controls.map((c) => [c.id, c]));
  return drafts.map((d) => {
    const placed = byId.get(d.id);
    if (!placed) throw new Error(`Clamping omitted pasted control ${d.id}`);
    return placed;
  });
}

function overlaps(doc: WindowDoc, placed: readonly ControlSpec[]): boolean {
  return placed.some((p) =>
    doc.controls.some((c) => c.type === p.type && c.parent === p.parent && coincides(c, p)),
  );
}

/**
 * The group's clamped landing. A step that clamping would fold back onto the
 * same pixels is not a free cell — keep walking, and when down-right is pinned
 * to the form's edge, walk up-left so a second paste still cascades.
 */
function cascade(doc: WindowDoc, sources: readonly ControlSpec[], step: number): ControlSpec[] {
  const origin = clampDrafts(
    doc,
    sources.map((source, index) => ({ ...source, id: `~paste${String(index)}` })),
  );
  const walk = (sign: 1 | -1): ControlSpec[] | null => {
    let current = origin;
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      if (!overlaps(doc, current)) return current;
      const key = rectKey(current);
      if (seen.has(key)) return null;
      seen.add(key);
      const nudged = current.map((c) => ({ ...c, x: c.x + sign * step, y: c.y + sign * step }));
      const next = clampDrafts(doc, nudged);
      if (rectKey(next) === key) return null;
      current = next;
    }
    return null;
  };
  return walk(1) ?? walk(-1) ?? origin;
}

/**
 * Appends copies of the payload's controls on top of `doc`. Returns the new
 * document and the pasted ids (the caller selects them). While any copy would
 * sit exactly on an existing control of the same type AFTER clamping into this
 * form, the whole group shifts one grid step — down-right, or up-left when the
 * edge would fold that step back onto the same pixels.
 */
export function pasteControls(
  doc: WindowDoc,
  payload: ClipboardPayload,
  grid = GRID,
  into: string | null = null,
): { doc: WindowDoc; ids: string[] } {
  // A type this project lacks (a UserControl of another project) is kept:
  // the designer shows it as a placeholder, as a file naming one does.
  const sources = payload.controls;
  if (!sources.length) return { doc, ids: [] };
  const step = grid > 0 ? grid : 1;
  const copied = new Set(sources.map((c) => c.id));
  const isRoot = (c: ControlSpec) => c.parent === undefined || !copied.has(c.parent);
  // The copies' outermost controls land in `into`; what was inside them
  // stays inside their copies, where it was.
  const home = (c: ControlSpec): ControlSpec => {
    const { parent: _was, ...rest } = c;
    return into ? { ...rest, parent: into } : rest;
  };
  const roots = cascade(doc, sources.filter(isRoot).map(home), step);
  const placed = new Map(sources.filter(isRoot).map((c, i) => [c.id, roots[i]]));
  const ids = new Map(sources.map((c) => [c.id, newControlId()]));
  const parentIds: ReadonlyMap<string | undefined, string> = ids;
  const pasted: ControlSpec[] = [];
  // A copy lands visible and movable: the Outline's lock and eye belong to
  // the control they were set on.
  for (const original of sources) {
    const { locked: _locked, hidden: _hidden, ...source } = placed.get(original.id) ?? original;
    const name = pasteName(source, { ...doc, controls: [...doc.controls, ...pasted] });
    const parent = isRoot(original) ? source.parent : parentIds.get(original.parent);
    const { parent: _old, ...rest } = source;
    const id = ids.get(original.id);
    if (id === undefined) throw new Error(`No pasted id for control ${original.id}`);
    pasted.push({
      ...rest,
      ...(parent ? { parent } : {}),
      id,
      name,
      tabIndex: doc.controls.length + pasted.length,
      props: { ...source.props },
    });
  }
  // Clamp each copy into THIS form (the payload may come from a larger one).
  const next = settleExclusive(
    applyRects({ ...doc, controls: [...doc.controls, ...pasted] }, pasted),
    pasted.map((c) => c.id),
  );
  // Select the outermost copies (their children come along with them).
  return {
    doc: next,
    ids: sources.filter(isRoot).map((c) => {
      const id = ids.get(c.id);
      if (id === undefined) throw new Error(`No pasted id for selected control ${c.id}`);
      return id;
    }),
  };
}

/** Copy + paste in one step (Duplicate). */
export function duplicateControls(
  doc: WindowDoc,
  ids: readonly string[],
  grid = GRID,
): { doc: WindowDoc; ids: string[] } {
  const payload = copyControls(doc, ids);
  if (!payload) return { doc, ids: [] };
  // The copy lands next to its original, in the same container.
  const first = doc.controls.find((c) => ids.includes(c.id));
  return pasteControls(doc, payload, grid, first?.parent ?? null);
}
