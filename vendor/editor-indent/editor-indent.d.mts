// Read-only indentation analysis. Imported only by the indentation worker;
// no EditorView is exported or constructed. Language packages retain internal
// view helpers, but this state/parse/indent API does not require a DOM.
export { EditorState } from "@codemirror/state";
export { IndentContext, getIndentation, indentString, ensureSyntaxTree,
  Language, indentNodeProp } from "@codemirror/language";
export { jsonLanguage } from "@codemirror/lang-json";
export { htmlLanguage } from "@codemirror/lang-html";
export { markdownLanguage } from "@codemirror/lang-markdown";
export { parseMixed } from "@lezer/common";
