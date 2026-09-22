// Designer clipboard — pure, bun-tested. Copy snapshots the selected controls
// (in z-order) into a self-contained payload; paste appends fresh copies on
// top with new ids, names that do not collide, and — when a copy would land
// exactly on a control it duplicates — an offset of one grid step so the paste
// is visible. The payload holds plain ControlSpecs, so it can move between two
// open projects (the app keeps ONE clipboard for all its windows).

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
): string {
  const names = new Set(taken.map((c) => c.name));
  if (control.name !== formName && !names.has(control.name)) return control.name;
  return nextName(control.type, taken as readonly ControlSpec[]);
}

function coincides(a: ControlSpec, b: ControlSpec): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * Appends copies of the payload's controls on top of `doc`. Returns the new
 * document and the pasted ids (the caller selects them). While any copy would
 * sit exactly on an existing control of the same type, the whole group shifts
 * one grid step down-right — so repeated pastes cascade instead of stacking.
 */
export function pasteControls(
  doc: FormDoc,
  payload: ClipboardPayload,
  grid = GRID,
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
  let offset = 0;
  const onTop = (dx: number) =>
    sources.some((s) =>
      doc.controls.some(
        (c) => c.type === s.type && coincides(c, { ...s, x: s.x + dx, y: s.y + dx }),
      ),
    );
  // Bounded: a form is finite, so an offset past its size stops mattering.
  while (onTop(offset) && offset < 10_000) offset += step;
  const pasted: ControlSpec[] = [];
  for (const source of sources) {
    const name = pasteName(source, [...doc.controls, ...pasted], doc.form.name);
    pasted.push({
      ...source,
      id: newControlId(),
      name,
      x: source.x + offset,
      y: source.y + offset,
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
): { doc: FormDoc; ids: string[] } {
  const payload = copyControls(doc, ids);
  return payload ? pasteControls(doc, payload, grid) : { doc, ids: [] };
}
