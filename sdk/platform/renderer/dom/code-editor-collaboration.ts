// Legacy DOM realization only. The native/shared registration carries Yjs
// values, never CodeMirror extensions or DOM plugins.
import { keymap, Prec } from "../../../../vendor/codemirror/codemirror.mjs";
import { yCollab, yUndoManagerKeymap } from "../../../../vendor/y-codemirror/y-codemirror.mjs";
import { codeEditorCollaborationOptions } from "../../code-editor-collaboration.ts";
import type { CodeEditorCollaborationId } from "../code-editor-contract.ts";

const bindings = new WeakMap<object, readonly unknown[]>();
export function codeEditorCollaborationExtensions(
  id: CodeEditorCollaborationId,
): readonly unknown[] {
  const options = codeEditorCollaborationOptions(id);
  let extensions = bindings.get(options);
  if (!extensions) {
    extensions = [
      yCollab(options.text, options.awareness, { undoManager: options.undoManager }),
      Prec.high(keymap.of(yUndoManagerKeymap)),
    ];
    bindings.set(options, extensions);
  }
  return extensions;
}
