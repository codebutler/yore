// Shared CodeMirror 6 editor for the in-world-web page editors (Weave, and
// Text). A lean assembly — editing + history + multi-selection + syntax
// highlighting — themed from our --c-* tokens so it flips with light/dark, and
// transparent so it sits on the app background. Multi-selection is enabled now
// so Collab (y-codemirror.next) can light up remote cursors later.
//
// Host languages are the OFFICIAL grammars: @codemirror/lang-markdown for .md
// pages (with inline raw HTML) and @codemirror/lang-html for .html pages (with
// embedded CSS/JS). Wren is embedded into the <?wren … ?> / <?= … ?>
// processing-instruction regions via parseMixed — the same mechanism lang-html
// uses to nest <style>/<script> and lang-php uses to nest <?php … ?>. The Wren
// side is a small StreamLanguage tokenizer (no parser-generator build).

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
  Language,
  LanguageSupport,
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  tags,
  Tag,
  parseMixed,
  markdownLanguage,
  htmlLanguage,
} from "../vendor/codemirror/codemirror.mjs";

const WREN_KW =
  /^(?:var|if|else|for|while|return|class|static|foreign|construct|import|as|is|in|this|super|break|continue|true|false|null)\b/;

// A tag of our own for the <?wren / <?= / ?> delimiters. We can't reuse
// tags.processingInstruction: the markdown grammar already tags its structural
// marks (#, -, >, **) with it, so sharing would repaint every markdown mark.
const wrenDelim = Tag.define();

// Pure-Wren stream tokenizer. parseMixed hands it only the text inside a
// processing-instruction node (e.g. `<?wren var n = 1 ?>` or `<?= n ?>`), so it
// owns the delimiters too — no host/markdown mode here, the official grammar is
// the host.
const wrenStreamParser = {
  token(stream) {
    if (stream.match(/^<\?wren\b/) || stream.match(/^<\?=/) || stream.match(/^<\?/)) return "delim";
    if (stream.match(/^\?>/)) return "delim";
    if (stream.match(/^\/\/.*/)) return "comment";
    if (stream.match(/^\/\*[\s\S]*?(?:\*\/|$)/)) return "comment";
    if (stream.match(/^"(?:\\.|[^"\\])*(?:"|$)/)) return "string";
    if (stream.match(/^\d+(?:\.\d+)?\b/)) return "number";
    if (stream.match(WREN_KW)) return "keyword";
    if (stream.match(/^[A-Za-z_]\w*/)) return null;
    stream.next();
    return null;
  },
  tokenTable: { delim: wrenDelim },
};

const wrenParser = StreamLanguage.define(wrenStreamParser).parser;

// The host grammars (markdown, html, and html's nested css/js) all surface a
// <? … ?> region under one of these node names — confirmed against @lezer/html
// (ProcessingInst) and @lezer/markdown (block + inline). parseMixed mounts the
// Wren tokenizer over each.
const PI_NODES = new Set(["ProcessingInst", "ProcessingInstruction", "ProcessingInstructionBlock"]);
const wrenWrap = parseMixed((node) =>
  PI_NODES.has(node.type.name) ? { parser: wrenParser } : null,
);

// .html pages — LRLanguage.configure threads the wrap through while keeping the
// language's data (comment tokens, indentation) intact.
const htmlWren = new LanguageSupport(htmlLanguage.configure({ wrap: wrenWrap }));

// .md pages — markdownLanguage is a plain Language (no .configure), so wrap the
// MarkdownParser and rebuild the Language around it, reusing its data facet.
const mdWren = new LanguageSupport(
  new Language(
    markdownLanguage.data,
    markdownLanguage.parser.configure({ wrap: wrenWrap }),
    [],
    "markdown",
  ),
);

// Restrained, theme-aware palette built from the four color tokens. Covers the
// Wren sub-mode plus the markdown / html / css / js tokens the host grammars
// emit; anything unmapped falls through to the default editor foreground.
const highlightStyle = HighlightStyle.define([
  // Wren
  { tag: wrenDelim, color: "rgb(var(--c-accent))", fontWeight: "bold" },
  { tag: tags.keyword, color: "rgb(var(--c-accent))" },
  { tag: tags.string, color: "rgb(var(--c-share))" },
  { tag: tags.number, color: "rgb(var(--c-warn))" },
  { tag: tags.comment, color: "rgb(var(--c-fg) / 0.5)", fontStyle: "italic" },
  // Markdown
  { tag: tags.heading, color: "rgb(var(--c-accent))", fontWeight: "bold" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.monospace, color: "rgb(var(--c-fg) / 0.75)" },
  { tag: [tags.link, tags.url], color: "rgb(var(--c-accent))", textDecoration: "underline" },
  { tag: tags.processingInstruction, color: "rgb(var(--c-fg) / 0.45)" },
  // HTML / CSS / JS
  { tag: [tags.tagName, tags.standard(tags.tagName)], color: "rgb(var(--c-accent))" },
  { tag: tags.angleBracket, color: "rgb(var(--c-fg) / 0.45)" },
  { tag: tags.attributeName, color: "rgb(var(--c-fg) / 0.7)" },
  { tag: tags.attributeValue, color: "rgb(var(--c-share))" },
  { tag: [tags.propertyName, tags.className], color: "rgb(var(--c-fg) / 0.7)" },
  {
    tag: [tags.definitionKeyword, tags.controlKeyword, tags.operatorKeyword],
    color: "rgb(var(--c-accent))",
  },
  { tag: tags.variableName, color: "rgb(var(--c-fg))" },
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

// Language keys are file-shaped: 'markdown' for .md pages, 'html' for .html.
const LANGS = { markdown: mdWren, html: htmlWren };

/**
 * Mount a CodeMirror editor into `parent`.
 *
 * @param {{
 *   parent: HTMLElement,
 *   doc?: string,
 *   language?: string | null,        // 'markdown' | 'html' | null (plain)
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
