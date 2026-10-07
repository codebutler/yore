// Host-independent text trees, selections and transaction mapping. Deliberately
// excludes @codemirror/view and its DOM/CSS machinery. No values from this
// bundle cross into the legacy CodeMirror view's separate state instance.
export { EditorState, EditorSelection, ChangeSet } from "@codemirror/state";
