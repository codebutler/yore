// Designer clipboard — pure, bun-tested. Copy snapshots the selected controls
// (in z-order) into a self-contained payload; paste appends fresh copies on
// top with new ids, names that do not collide, and — when a copy would land
// exactly on a control it duplicates — an offset of one grid step, measured
// after clamping, so the paste is visible. The payload holds plain
// ControlSpecs, so it can move between two open projects (the app keeps ONE
// clipboard for all its windows).

import { controlType } from "./controls/registry.ts";
import {
  GRID,
  applyRects,
  newControlId,
  nextName,
  type ControlSpec,
  type FormDoc,
} from "./form-model.ts";

export interface ClipboardPayload {
  readonly kind: "wrench-controls";
  readonly controls: readonly ControlSpec[];
}

/** The selected controls, in z-order; null when nothing is selected. */
export function copyControls(doc: FormDoc, ids: readonly string[]): ClipboardPayload | null {
  const wanted = new Set(ids);
  const controls = doc.controls.filter((c) => wanted.has(c.id));
  return controls.length ? { kind: "wrench-controls", controls } : null;
}

/** A pasted control keeps its name when it is free; otherwise it takes the
 *  type's next ordinal (`Button1` → `Button2`), counting the controls pasted
 *  before it so one paste never reuses a name twice. */
export function pasteName(
  control: Pick<ControlSpec, "name" | "type">,
  taken: readonly Pick<ControlSpec, "name">[],
  formName: string,
  elsewhere: ReadonlySet<string> = new Set(),
): string {
  const names = new Set(taken.map((c) => c.name));
  if (control.name !== formName && !names.has(control.name) && !elsewhere.has(control.name))
    return control.name;
  return nextName(control.type, taken, elsewhere);
}

function coincides(a: ControlSpec, b: ControlSpec): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function rectKey(controls: readonly ControlSpec[]): string {
  return controls.map((c) => `${c.x},${c.y},${c.width},${c.height}`).join(";");
}

/** Where these drafts land after the form clamps them. Draft ids must not
 *  collide with controls already on the form. */
function clampDrafts(doc: FormDoc, drafts: readonly ControlSpec[]): ControlSpec[] {
  const next = applyRects({ ...doc, controls: [...doc.controls, ...drafts] }, drafts);
  const byId = new Map(next.controls.map((c) => [c.id, c]));
  return drafts.map((d) => byId.get(d.id)!);
}

function overlaps(doc: FormDoc, placed: readonly ControlSpec[]): boolean {
  return placed.some((p) => doc.controls.some((c) => c.type === p.type && coincides(c, p)));
}

/**
 * The group's clamped landing. A step that clamping would fold back onto the
 * same pixels is not a free cell — keep walking, and when down-right is pinned
 * to the form's edge, walk up-left so a second paste still cascades.
 */
function cascade(doc: FormDoc, sources: readonly ControlSpec[], step: number): ControlSpec[] {
  const origin = clampDrafts(
    doc,
    sources.map((source, index) => ({ ...source, id: `~paste${index}` })),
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
  doc: FormDoc,
  payload: ClipboardPayload,
  grid = GRID,
  elsewhere: ReadonlySet<string> = new Set(),
): { doc: FormDoc; ids: string[] } {
  const sources = payload.controls.filter((c) => {
    try {
      controlType(c.type);
      return true;
    } catch {
      return false;
    }
  });
  if (!sources.length) return { doc, ids: [] };
  const step = grid > 0 ? grid : 1;
  const placed = cascade(doc, sources, step);
  const pasted: ControlSpec[] = [];
  // A copy lands visible and movable: the Outline's lock and eye belong to
  // the control they were set on.
  for (const { locked: _locked, hidden: _hidden, ...source } of placed) {
    const name = pasteName(source, [...doc.controls, ...pasted], doc.form.name, elsewhere);
    pasted.push({
      ...source,
      id: newControlId(),
      name,
      tabIndex: doc.controls.length + pasted.length,
      props: { ...source.props },
    });
  }
  // Clamp each copy into THIS form (the payload may come from a larger one).
  const next = applyRects({ ...doc, controls: [...doc.controls, ...pasted] }, pasted);
  return { doc: next, ids: pasted.map((c) => c.id) };
}

/** Copy + paste in one step (Duplicate). */
export function duplicateControls(
  doc: FormDoc,
  ids: readonly string[],
  grid = GRID,
  elsewhere: ReadonlySet<string> = new Set(),
): { doc: FormDoc; ids: string[] } {
  const payload = copyControls(doc, ids);
  return payload ? pasteControls(doc, payload, grid, elsewhere) : { doc, ids: [] };
}
