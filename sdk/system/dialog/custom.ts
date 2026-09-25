// customDialog: a system dialog around a toolkit body (a form, a picker).
// Every other dialog is in sdk/system/dialog.ts, the Dialog service Wren
// scripts share. This one is a module of its own, and not a Wren service,
// because its body is a widget tree: a script reaches the toolkit through
// Wrench forms until G1 generates the widgets, and then this joins Dialog.
//
//   const ok = await customDialog({ title: "Shape", body, parent: cx.window });
//
// Pass the owning window as `parent` (a sheet on it) and the app's lifetime as
// `signal` (getProc(id).signal) for a parentless one, same as the others.

export { customDialog, type DialogExtraButton, type DialogResize } from "./internal/open-dialog.ts";
