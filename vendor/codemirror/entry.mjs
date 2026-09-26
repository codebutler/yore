// Re-export surface for sdk/platform/code-editor-vendor.ts — a CodeMirror 6 setup for the
// in-world-web page editors (Weave, Text). We assemble the extensions
// ourselves (no basicSetup) to keep the feature set deliberate: editing,
// history, multi-selection, and syntax highlighting.
//
// Host languages are the OFFICIAL grammars — @codemirror/lang-markdown (for
// .md pages, with inline HTML) and @codemirror/lang-html (for .html pages,
// with embedded CSS/JS). Wren is embedded into the <?wren …?> / <?=…?>
// processing-instruction regions via parseMixed — the same mechanism lang-html
// uses for <style>/<script> and lang-php uses for <?php ?>.
//
// Bundled (deps inlined) into vendor/codemirror/codemirror.mjs by
// vendor/build.sh.

export {
  EditorState,
  Compartment,
  Prec,
  // Used by y-codemirror.next (redirected here as its external @codemirror/state
  // so the binding shares this one CM-state copy — see vendor/y-codemirror).
  Facet,
  Annotation,
  EditorSelection,
  RangeSet,
  // Signature help's popup: a CodeMirror tooltip (so it flips/shrinks inside
  // the editor like completion), held in a state field.
  StateField,
  StateEffect,
} from "@codemirror/state";
export {
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
  lineNumbers,
  highlightActiveLineGutter,
  // Breakpoint gutter for code editors that debug.
  gutter,
  GutterMarker,
  // Used by y-codemirror.next (redirected here as its external @codemirror/view).
  ViewPlugin,
  WidgetType,
  Decoration,
  tooltips,
  showTooltip,
} from "@codemirror/view";
export {
  history,
  historyKeymap,
  defaultKeymap,
  indentWithTab,
  // Surface CM's history commands so the editor wrapper can expose
  // canUndo/canRedo/undo/redo (the document-window menu reads them).
  undo,
  redo,
  undoDepth,
  redoDepth,
} from "@codemirror/commands";
export {
  StreamLanguage,
  LRLanguage,
  Language,
  LanguageSupport,
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  // Code folding over app-supplied ranges (CodeEditor.foldRanges).
  foldService,
  foldGutter,
  codeFolding,
  foldKeymap,
  foldAll,
  foldEffect,
  unfoldAll,
  foldedRanges,
} from "@codemirror/language";
export { tags, Tag } from "@lezer/highlight";
export { parseMixed } from "@lezer/common";
export { markdown, markdownLanguage } from "@codemirror/lang-markdown";
export { html, htmlLanguage } from "@codemirror/lang-html";
export { json, jsonLanguage } from "@codemirror/lang-json";
export {
  search,
  searchKeymap,
  openSearchPanel,
  findNext,
  findPrevious,
} from "@codemirror/search";
export {
  closeBrackets,
  closeBracketsKeymap,
  autocompletion,
  completionKeymap,
} from "@codemirror/autocomplete";
export { linter, lintGutter, setDiagnostics } from "@codemirror/lint";
