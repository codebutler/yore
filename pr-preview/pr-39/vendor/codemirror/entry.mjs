// Re-export surface for js/code-editor.js — a lean CodeMirror 6 setup for the
// in-world-web page editors (Weave, Text). We assemble the extensions
// ourselves (no basicSetup) to keep the bundle small and the feature set
// deliberate: editing + history + multi-selection + syntax highlighting.
// Bundled (deps inlined) into vendor/codemirror/codemirror.mjs by
// vendor/build.sh.

export { EditorState, Compartment } from "@codemirror/state";
export {
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
} from "@codemirror/view";
export { history, historyKeymap, defaultKeymap, indentWithTab } from "@codemirror/commands";
export {
  StreamLanguage,
  LanguageSupport,
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
} from "@codemirror/language";
export { tags } from "@lezer/highlight";
