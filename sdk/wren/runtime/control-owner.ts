// Which run form a control its form's Wren built belongs to, read off its
// controlId (control-source.ts): "<form>/<designer id>" for the form's own,
// "<form>/<placing id>/<id>" for a UserControl's (a UserControl's run id
// is its placing control's), and "…@<row>" for a Repeater row's. So a
// control names its form from the moment it is built, a row's before it is
// in its list, and whichever form is current then (another form's Load that
// added an item, or that handed it a block) never owns it.
//
// The one rule both hosts use: runtime.ts and the headless program host.

/** The form a controlId names and the designer id of the control itself,
 *  or null for an id that names no form (a widget code made and never
 *  added, or one that is not a control). */
export function controlOwner(
  controlId: string,
): { readonly formId: string; readonly designId: string } | null {
  const at = controlId.indexOf("/");
  if (at <= 0) return null;
  const last = controlId.slice(controlId.lastIndexOf("/") + 1);
  return { formId: controlId.slice(0, at), designId: last.replace(/@.*$/, "") };
}
