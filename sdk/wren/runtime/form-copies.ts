// Copies of a form (G3.3) — pure, bun-tested, no DOM/VFS at load.
//
// A form's class may be constructed more than once (`Note.new(path)`); each
// copy is a form of its own to the run: its own window, its own controls,
// its own place. The run gives the n-th copy of form `f_1` the id `f_1~n`,
// and a copy of its designer document whose control, command and popup ids carry
// the same suffix, so every map the run keeps by id (controls, commands, events)
// holds the copies apart with no other change. The default copy
// (`Forms.Note`) keeps the designer's ids.

import type { FormDoc } from "./form-model.ts";

const SEP = "~";

/** The id the n-th copy of form `docId` has (n ≥ 1). */
export function copyFormId(docId: string, n: number): string {
  return `${docId}${SEP}${n}`;
}

/** The designer form a run form is a copy of (its own id for the default
 *  copy). */
export function docFormId(formId: string): string {
  const at = formId.indexOf(SEP);
  return at < 0 ? formId : formId.slice(0, at);
}

/** Whether a run form is the designer's own (not a `Note.new()` copy). */
export function isDefaultCopy(formId: string): boolean {
  return !formId.includes(SEP);
}

/** A designed control's, command's or popup's id on run form `formId`. */
export function copyObjectId(formId: string, objectId: string): string {
  const at = formId.indexOf(SEP);
  return at < 0 ? objectId : `${objectId}${formId.slice(at)}`;
}

/** Form `formId`'s document: the designer's, its object ids made its own. */
export function copyDoc(doc: FormDoc, formId: string): FormDoc {
  if (isDefaultCopy(formId)) return doc;
  const id = (objectId: string) => copyObjectId(formId, objectId);
  return {
    ...doc,
    controls: doc.controls.map((c) => ({
      ...c,
      id: id(c.id),
      ...(c.parent ? { parent: id(c.parent) } : {}),
    })),
    commands: doc.commands.map((m) => ({
      ...m,
      id: id(m.id),
      ...(m.parent ? { parent: id(m.parent) } : {}),
    })),
    popups: doc.popups.map((p) => ({ ...p, id: id(p.id) })),
  };
}
