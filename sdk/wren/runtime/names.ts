// The shapes of a project's names and the parse error a file raises: a leaf
// (no imports), so a model that needs them (record-model.ts) does not pull
// in form-model.ts, which imports the prelude, which imports the models —
// an ESM cycle that leaves form-model's reserved names uninitialised in the
// browser. form-model.ts re-exports them, so every other import is unchanged.

/** Windows and modules are classes: `class Main is Window`, `Windows.Main`,
 *  `Contacts.load()`. A capitalised name is a module-level name in Wren. */
export const CLASS_NAME_RE = /^[A-Z][A-Za-z0-9_]*$/;

/** Controls, commands and popups belong to their window (M2): inside the window's code
 *  a lowercase bare name is a send to `this`, and the window's run class has
 *  one getter per control (`button1`), so `button1.text` reaches it; from
 *  anywhere else it is `Windows.Main.button1`. So their names start
 *  lowercase. A trailing `_` marks Wrench's own members (`raise_`, `id_`). */
export const CONTROL_NAME_RE = /^[a-z][A-Za-z0-9_]*$/;

/** A control's, command's or popup's id in the file (`c_9f2`): letters,
 *  digits, `_` and `-`. A form's Wren is generated from its controls
 *  (control-source.ts), and a file may come from anyone (a YoreLink share,
 *  a downloaded app), so an id is only ever one of these: no quote, `%` or
 *  `/` reaches the source an id is spelled in. */
export const OBJECT_ID_RE = /^[A-Za-z0-9_-]+$/;

export class FormParseError extends Error {
  override readonly name = "FormParseError";
}

/** The rows of a command a formula may drive (its `binds:`). */
export const COMMAND_BIND_KEYS: readonly string[] = [
  "enabled",
  "visible",
  "checked",
  "text",
  "icon",
];
