// Shared CodeMirror 6 editor for the in-world-web page editors (Weave, and
// Text). A lean assembly — editing + history + multi-selection + syntax
// highlighting — themed from our --c-* tokens so it flips with light/dark, and
// transparent so it sits on the app background. Multi-selection is on because
// Collab (y-codemirror.next, wired via setCollab) lights up remote cursors as
// additional selection ranges.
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
  undo,
  redo,
  undoDepth,
  redoDepth,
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
} from "../../vendor/codemirror/codemirror.mjs";
// Type-only imports straight from the real (already-vendored, same-version —
// see vendor/codemirror/SOURCE.md) npm packages: the vendored bundle's
// codemirror.d.mts type sibling only re-exports the symbols code-editor.ts
// imports as VALUES, not every ambient type these signatures need, and
// pulling the types from the actual packages (already in node_modules,
// erased at build time — no runtime dependency added) beats hand-rolling
// duck-typed shapes.
import type { StreamParser, StringStream } from "@codemirror/language";
import type { MarkdownParser } from "@lezer/markdown";
import type { Extension } from "@codemirror/state";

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
const wrenStreamParser: StreamParser<unknown> = {
  token(stream: StringStream) {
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
// Markdown nodes that carry raw HTML — @lezer/markdown leaves these untagged
// internally, so without a nested HTML parser tags/attrs render as plain text.
// The official `markdown()` factory does this same nesting; we replicate it
// here because we use `markdownLanguage` directly (to stack our Wren wrap on
// top).
const HTML_NODES = new Set(["HTMLBlock", "HTMLTag", "CommentBlock"]);

const wrenWrap = parseMixed((node) =>
  PI_NODES.has(node.type.name) ? { parser: wrenParser } : null,
);

// HTML parser with Wren nested inside its <?…?> regions — used both as the
// .html-page parser and as the inner parser for raw-HTML regions in .md pages.
const htmlParserWithWren = htmlLanguage.parser.configure({ wrap: wrenWrap });

const mdMixedWrap = parseMixed((node) => {
  const name = node.type.name;
  if (PI_NODES.has(name)) return { parser: wrenParser };
  if (HTML_NODES.has(name)) return { parser: htmlParserWithWren };
  return null;
});

// .html pages — LRLanguage.configure threads the wrap through while keeping the
// language's data (comment tokens, indentation) intact.
const htmlWren = new LanguageSupport(htmlLanguage.configure({ wrap: wrenWrap }));

// .md pages — markdownLanguage is a plain Language (no .configure), so wrap the
// MarkdownParser and rebuild the Language around it, reusing its data facet.
const mdWren = new LanguageSupport(
  new Language(
    markdownLanguage.data,
    // Typed as the abstract Parser, but at runtime it's a MarkdownParser,
    // which does have .configure.
    (markdownLanguage.parser as MarkdownParser).configure({ wrap: mdMixedWrap }),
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

// Standalone Wren highlighting — the same StreamLanguage tokenizer used by
// the <?wren …?> nested mode, exposed as a top-level language for Script
// Editor. The tokenizer's delimiter rules harmlessly never match on pure
// Wren source (there's no <?wren or ?> in a .wren file).
const wrenLang = new LanguageSupport(StreamLanguage.define(wrenStreamParser));

// Language keys are file-shaped: 'markdown' for .md pages, 'html' for .html,
// 'wren' for .wren scripts.
const LANGS = { markdown: mdWren, html: htmlWren, wren: wrenLang };
type LangKey = keyof typeof LANGS;

/**
 * Mount a CodeMirror editor into `parent`.
 *
 * `onChange` fires on EVERY doc change that wasn't a `setValue` (file load),
 * including changes pushed in by a collab binding — so save/counts stay in
 * sync with remote edits. `onUserEdit` is a strict subset: fires only when
 * a local user input/delete transaction is what changed the doc, so callers
 * can flip a "dirty" flag without remote ySync transactions tripping it.
 *
 * `setCollab(ext)` installs (or clears with `null`) a collab extension —
 * typically the array returned by `yCollab(yText, awareness, …)`. It rides
 * its own Compartment so collab can come and go during a session without
 * rebuilding the editor.
 *
 * @param {{
 *   parent: HTMLElement,
 *   doc?: string,
 *   language?: string | null,        // 'markdown' | 'html' | null (plain)
 *   onChange?: (value: string) => void,
 *   onUserEdit?: () => void,
 *   onSelectionChange?: () => void,
 *   onFocus?: () => void,
 *   readOnly?: boolean,
 *   extensions?: Extension[],
 * }} opts
 */
export function createCodeEditor({
  parent,
  doc = "",
  language = null,
  onChange,
  onUserEdit,
  onSelectionChange,
  onFocus,
  readOnly = false,
  extensions = [],
}: {
  parent: HTMLElement;
  doc?: string;
  language?: string | null; // 'markdown' | 'html' | null (plain)
  onChange?: (value: string) => void;
  onUserEdit?: () => void;
  onSelectionChange?: () => void;
  onFocus?: () => void;
  readOnly?: boolean;
  extensions?: Extension[];
}) {
  const langCompartment = new Compartment();
  const roCompartment = new Compartment();
  const collabCompartment = new Compartment();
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
        langCompartment.of(LANGS[language as LangKey] || []),
        roCompartment.of(EditorState.readOnly.of(readOnly)),
        collabCompartment.of([]),
        ...extensions,
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !suppress) {
            // Local user edit = a transaction with a CM "input" or "delete"
            // userEvent. Remote applies from y-codemirror's ySync dispatch
            // carry no userEvent (just a ySyncAnnotation), so they don't
            // count — that's what keeps the dirty flag clean during collab.
            if (
              onUserEdit &&
              u.transactions.some((tr) => tr.isUserEvent("input") || tr.isUserEvent("delete"))
            ) {
              onUserEdit();
            }
            if (onChange) onChange(view.state.doc.toString());
          }
          if (u.selectionSet && onSelectionChange) onSelectionChange();
          if (u.focusChanged && view.hasFocus && onFocus) onFocus();
        }),
      ],
    }),
  });

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue(text: string) {
      suppress = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      suppress = false;
    },
    focus: () => view.focus(),
    setReadOnly: (ro: boolean) =>
      view.dispatch({ effects: roCompartment.reconfigure(EditorState.readOnly.of(ro)) }),
    setLanguage: (lang: string | null) =>
      view.dispatch({ effects: langCompartment.reconfigure(LANGS[lang as LangKey] || []) }),
    // `ext` is the opaque collab extension array a document app's share.js
    // builds (yCollab + undo keymap) — see the file-level setCollab doc
    // comment above. Matches the `unknown[] | null` contract the toolkit's
    // CodeEditor widget and Text's share.ts already declare for this seam;
    // cast at the one point CodeMirror's own Extension type is required.
    setCollab: (ext: unknown[] | null) =>
      view.dispatch({ effects: collabCompartment.reconfigure((ext ?? []) as Extension) }),
    // CM history queries / commands surfaced for the document-window menu
    // (Undo / Redo items) and any app that wants menu-driven history.
    canUndo: () => undoDepth(view.state) > 0,
    canRedo: () => redoDepth(view.state) > 0,
    undo: () => undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }),
    redo: () => redo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }),
    destroy: () => view.destroy(),
  };
}
