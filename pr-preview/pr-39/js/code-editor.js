// Shared CodeMirror 6 editor for the in-world-web page editors (Weave, and
// Text). A lean assembly — editing + history + multi-selection + syntax
// highlighting — themed from our --c-* tokens so it flips with light/dark, and
// transparent so it sits on the app background. Multi-selection is enabled now
// so Collab (y-codemirror.next) can light up remote cursors later.
//
// The one custom language is "wren-template": Markdown (or HTML) with embedded
// <?wren … ?> / <?= … ?> blocks — a host language with scriptlets, exactly the
// PHP-in-HTML shape. It's a StreamLanguage (a small stream tokenizer, no
// parser-generator build): light markdown + a Wren sub-mode between the tags.

import {
  EditorState,
  Compartment,
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
  history,
  historyKeymap,
  defaultKeymap,
  indentWithTab,
  StreamLanguage,
  LanguageSupport,
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  tags,
} from "../vendor/codemirror/codemirror.mjs";

const WREN_KW =
  /^(?:var|if|else|for|while|return|class|static|foreign|construct|import|as|is|in|this|super|break|continue|true|false|null)\b/;

// Stream tokenizer: a markdown host that drops into a Wren sub-mode between
// <?wren …?> / <?=…?> and back out at ?>. Token names map to highlight tags
// via tokenTable below.
const wrenTemplateParser = {
  startState: () => ({ mode: "host" }),
  token(stream, state) {
    // Wren sub-mode — inside <?wren … ?> / <?= … ?>.
    if (state.mode === "wren") {
      if (stream.match(/^\?>/)) {
        state.mode = "host";
        return "delim";
      }
      if (stream.match(/^\/\/.*/)) return "comment";
      if (stream.match(/^"(?:\\.|[^"\\])*"/)) return "str";
      if (stream.match(/^\d+(?:\.\d+)?\b/)) return "num";
      if (stream.match(WREN_KW)) return "kw";
      if (stream.match(/^[A-Za-z_]\w*/)) return null;
      stream.next();
      return null;
    }
    // HTML-tag sub-mode — <div class="…"> attributes between < and >.
    if (state.mode === "tag") {
      if (stream.match(/^\/?>/)) {
        state.mode = "host";
        return null;
      }
      if (stream.match(/^"[^"]*"|^'[^']*'/)) return "str";
      if (stream.match(/^[a-zA-Z_:][-\w:]*/)) return "attr";
      stream.next();
      return null;
    }
    // Host — Markdown with raw HTML, plus entry into the sub-modes.
    if (stream.match(/^<\?wren\b/) || stream.match(/^<\?=/)) {
      state.mode = "wren";
      return "delim";
    }
    if (stream.match(/^<!--[\s\S]*?-->/)) return "comment";
    if (stream.match(/^<\/?[a-zA-Z][\w-]*/)) {
      state.mode = "tag";
      return "tagName";
    }
    if (stream.sol() && stream.match(/^#{1,6}\s.*/)) return "h";
    if (stream.match(/^`[^`\n]*`/)) return "code";
    if (stream.match(/^\*\*[^*\n]+\*\*/)) return "strong";
    if (stream.match(/^(?:\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/)) return "em";
    if (stream.match(/^!?\[[^\]\n]*\]\([^)\n]*\)/)) return "link";
    stream.next();
    return null;
  },
  tokenTable: {
    delim: tags.processingInstruction,
    kw: tags.keyword,
    str: tags.string,
    num: tags.number,
    comment: tags.comment,
    tagName: tags.tagName,
    attr: tags.attributeName,
    h: tags.heading,
    strong: tags.strong,
    em: tags.emphasis,
    code: tags.monospace,
    link: tags.link,
  },
};

const wrenTemplate = new LanguageSupport(StreamLanguage.define(wrenTemplateParser));

// Restrained, theme-aware palette built from the four color tokens.
const highlightStyle = HighlightStyle.define([
  { tag: tags.processingInstruction, color: "rgb(var(--c-accent))", fontWeight: "bold" },
  { tag: tags.keyword, color: "rgb(var(--c-accent))" },
  { tag: tags.tagName, color: "rgb(var(--c-accent))" },
  { tag: tags.attributeName, color: "rgb(var(--c-fg) / 0.7)" },
  { tag: tags.string, color: "rgb(var(--c-share))" },
  { tag: tags.number, color: "rgb(var(--c-warn))" },
  { tag: tags.comment, color: "rgb(var(--c-fg) / 0.5)", fontStyle: "italic" },
  { tag: tags.heading, color: "rgb(var(--c-accent))", fontWeight: "bold" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.monospace, color: "rgb(var(--c-fg) / 0.75)" },
  { tag: tags.link, color: "rgb(var(--c-accent))", textDecoration: "underline" },
]);

const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "rgb(var(--c-fg))",
    background: "var(--bg-input, var(--bg-window))",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "'Geist Mono', monospace",
    fontSize: "13px",
    lineHeight: "1.5",
    overflow: "auto",
  },
  ".cm-content": { padding: "12px 0", caretColor: "rgb(var(--c-fg))" },
  ".cm-line": { padding: "0 14px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "rgb(var(--c-fg))" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    background: "rgb(var(--c-accent) / 0.25)",
  },
  ".cm-activeLine": { background: "rgb(var(--c-fg) / 0.04)" },
});

const LANGS = { "wren-template": wrenTemplate };

/**
 * Mount a CodeMirror editor into `parent`.
 *
 * @param {{
 *   parent: HTMLElement,
 *   doc?: string,
 *   language?: string | null,        // 'wren-template' or null (plain)
 *   onChange?: (value: string) => void,
 *   onFocus?: () => void,
 *   readOnly?: boolean,
 * }} opts
 */
export function createCodeEditor({
  parent,
  doc = "",
  language = null,
  onChange,
  onFocus,
  readOnly = false,
}) {
  const langCompartment = new Compartment();
  const roCompartment = new Compartment();
  // setValue marks the transaction so loading a file doesn't look like typing.
  let suppress = false;

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        bracketMatching(),
        indentOnInput(),
        EditorView.lineWrapping,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        syntaxHighlighting(highlightStyle),
        baseTheme,
        langCompartment.of(LANGS[language] || []),
        roCompartment.of(EditorState.readOnly.of(readOnly)),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !suppress && onChange) onChange(view.state.doc.toString());
          if (u.focusChanged && view.hasFocus && onFocus) onFocus();
        }),
      ],
    }),
  });

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue(text) {
      suppress = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      suppress = false;
    },
    focus: () => view.focus(),
    setReadOnly: (ro) =>
      view.dispatch({ effects: roCompartment.reconfigure(EditorState.readOnly.of(ro)) }),
    setLanguage: (lang) =>
      view.dispatch({ effects: langCompartment.reconfigure(LANGS[lang] || []) }),
    destroy: () => view.destroy(),
  };
}
