// Type sibling for codemirror.mjs (see vendor/yjs/yjs.d.mts for the pattern).
export {
  EditorState,
  Compartment,
  Prec,
  Facet,
  Annotation,
  EditorSelection,
  RangeSet,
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
  gutter,
  GutterMarker,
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
