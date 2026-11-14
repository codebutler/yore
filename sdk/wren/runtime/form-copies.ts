// Copies of a form (G3.3) — pure, bun-tested, no DOM/VFS at load.
//
// A form's class may be constructed more than once (`Note.new(path)`); each
// copy is a form of its own to the run: its own window, its own controls,
// its own place. The run gives the n-th copy of form `f_1` the id `f_1~n`
// (its Wren builds the copy's own controls, control-source.ts); a test run
// names a copy's control by the designer's id with the same suffix
// (`copyObjectId`). The default copy (`Forms.Note`) keeps the designer's ids.

const SEP = "~";

/** The id the n-th copy of form `docId` has (n ≥ 1). */
export function copyFormId(docId: string, n: number | string): string {
  return `${docId}${SEP}${String(n)}`;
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
