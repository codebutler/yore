// Shared CodeMirror 6 editor for the in-world-web page editors (Spin, and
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
  Prec,
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
  lineNumbers,
  highlightActiveLineGutter,
  Decoration,
  gutter as markerGutter,
  GutterMarker,
  ViewPlugin,
  WidgetType,
  search,
  searchKeymap,
  openSearchPanel,
  findNext,
  findPrevious,
  closeBrackets,
  closeBracketsKeymap,
  autocompletion,
  completionKeymap,
  lintGutter,
  setDiagnostics,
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
  foldService,
  foldGutter,
  codeFolding,
  foldKeymap,
  foldEffect,
  unfoldAll,
  tags,
  Tag,
  parseMixed,
  markdownLanguage,
  htmlLanguage,
  json,
  tooltips,
  showTooltip,
  StateField,
  StateEffect,
} from "../../../../vendor/codemirror/codemirror.mjs";
import { tabDbg } from "../../tab-routing-debug.ts";
import { MONO_FONT_STACK } from "../../font-assets.ts";
import {
  EMPTY_CODE_EDITOR_HISTORY,
  PROGRAM_EDIT_EVENT,
  codeEditorEditLabel,
  trackCodeEditorHistory,
  type CodeEditorHistory,
} from "../../code-editor-history.ts";
// Type-only imports straight from the real (already-vendored, same-version —
// see vendor/codemirror/SOURCE.md) npm packages: the vendored bundle's
// codemirror.d.mts type sibling only re-exports the symbols code-editor.ts
// imports as VALUES, not every ambient type these signatures need, and
// pulling the types from the actual packages (already in node_modules,
// erased at build time — no runtime dependency added) beats hand-rolling
// duck-typed shapes.
import type { StreamParser, StringStream } from "@codemirror/language";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { MarkdownParser } from "@lezer/markdown";
import type { Extension } from "@codemirror/state";
import type { DecorationSet, Tooltip, ViewUpdate } from "@codemirror/view";
import {
  completionChain,
  completionMembersAt,
  completionSymbolsAt,
} from "../code-editor-completion.ts";
import type {
  CodeEditorBounds,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
  CodeEditorDataTip,
  CodeEditorDiagnostic,
  CodeEditorFoldRange,
  CodeEditorHighlight,
  CodeEditorHover,
  CodeEditorInlayHint,
  CodeEditorSemanticToken,
  CodeEditorSignatureHelp,
  CodeEditorContextCompletion,
  CodeEditorTextEdit,
} from "../code-editor-contract.ts";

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
//
// Type annotations (`total(items as List(of Item)) as Num or Null`) use three
// words that are keywords only there: `as` always is one; `of` is one right
// after `(` and before a name (`List(of Item)`, `class Stack(of T)`, but not
// the parameter in `add(of)`); `or` is one inside the
// type an `as` begins, which runs to the next `{`, `=`, `|`, `in`, an
// unmatched `)` or `,`, or the line's end. `record` is one when it begins a
// line followed by a name.
export interface WrenStreamState {
  /** Inside the type an `as` began. */
  type: boolean;
  /** Parentheses opened inside that type. */
  depth: number;
}

export const wrenStreamParser: StreamParser<WrenStreamState> = {
  startState: () => ({ type: false, depth: 0 }),
  copyState: (state) => ({ ...state }),
  token(stream: StringStream, state: WrenStreamState) {
    if (stream.sol()) {
      state.type = false;
      state.depth = 0;
    }
    if (stream.match(/^<\?wren\b/) || stream.match(/^<\?=/) || stream.match(/^<\?/)) return "delim";
    if (stream.match(/^\?>/)) return "delim";
    if (stream.match(/^\/\/.*/)) return "comment";
    if (stream.match(/^\/\*[\s\S]*?(?:\*\/|$)/)) return "comment";
    if (stream.match(/^"(?:\\.|[^"\\])*(?:"|$)/)) return "string";
    if (stream.match(/^\d+(?:\.\d+)?\b/)) return "number";
    if (/^\s*$/.test(stream.string.slice(0, stream.pos)) && stream.match(/^record(?=\s+[A-Za-z_])/))
      return "keyword";
    if (stream.match(WREN_KW)) {
      const word = stream.current();
      if (word === "as") {
        state.type = true;
        state.depth = 0;
      } else if (word === "in") state.type = false;
      return "keyword";
    }
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current();
      if (word === "or" && state.type) return "keyword";
      if (
        word === "of" &&
        /\(\s*$/.test(stream.string.slice(0, stream.start)) &&
        /^\s+[A-Za-z_]/.test(stream.string.slice(stream.pos))
      )
        return "keyword";
      return null;
    }
    const ch = stream.next();
    if (state.type) {
      if (ch === "(") state.depth++;
      else if (ch === ")") {
        if (state.depth === 0) state.type = false;
        else state.depth--;
      } else if ((ch === "," && state.depth === 0) || ch === "{" || ch === "=" || ch === "|")
        state.type = false;
    }
    return null;
  },
  tokenTable: { delim: wrenDelim },
};

const wrenParser = StreamLanguage.define(wrenStreamParser).parser;

// The host grammars (markdown, html, and html's nested sdk/platform/renderer/dom/styles/js) all surface a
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
  // TypeScript's type-like names (PascalCase)
  { tag: tags.typeName, color: "rgb(var(--c-danger))" },
]);

// A CodeMirror theme sheet has no stylesheet URL, so a relative mask
// resolves against the document. PR previews live under a subpath; an
// absolute URL built from this module keeps the icon on that same origin.
const closeIconUrl = new URL("../../../../img/icons/pixelarticons/close.svg", import.meta.url).href;
const lightbulbIconUrl = new URL(
  "../../../../img/icons/pixelarticons/lightbulb.svg",
  import.meta.url,
).href;
const executionIconUrl = new URL(
  "../../../../img/icons/pixelarticons/arrow-right.svg",
  import.meta.url,
).href;

/** The box of the nearest ancestor (across shadow roots) that is taller
 *  than `dom` and clips its overflow — where a popup can show without being
 *  cut off — or the viewport when nothing clips. */
function clippingSpace(dom: HTMLElement): DOMRect {
  const own = dom.getBoundingClientRect();
  let node: Element | null = dom.parentElement;
  while (node) {
    const box = node.getBoundingClientRect();
    if (box.height > own.height && getComputedStyle(node).overflow !== "visible") return box;
    const root = node.parentElement ? null : node.getRootNode();
    node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return new DOMRect(0, 0, innerWidth, innerHeight);
}

/** An inlay hint: a label in the text that is not part of it. */
class InlayHintWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly kind: CodeEditorInlayHint["kind"],
    readonly insert: string | undefined,
  ) {
    super();
  }
  override eq(other: InlayHintWidget): boolean {
    return other.label === this.label && other.kind === this.kind && other.insert === this.insert;
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = `cm-inlay-hint cm-inlay-hint-${this.kind}`;
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.label;
    const insert = this.insert;
    if (insert !== undefined && !view.state.readOnly) {
      // A written-down hint: double-click puts it in the text, one edit.
      span.classList.add("cm-inlay-hint-writable");
      span.addEventListener("dblclick", (e) => {
        e.preventDefault();
        const at = view.posAtDOM(span);
        view.dispatch({
          changes: { from: at, insert },
          selection: { anchor: at + insert.length },
          userEvent: "input.annotate",
        });
        view.focus();
      });
    }
    return span;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** The text an empty editor shows (`placeholder` state). */
class PlaceholderWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: PlaceholderWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-placeholder";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text;
    return span;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "rgb(var(--c-fg))",
    background: "var(--bg-input, var(--bg-window))",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: MONO_FONT_STACK,
    // Untracked: the desktop's inherited letter-spacing would turn off the
    // font's contextual alternates (Monaspace's texture healing).
    letterSpacing: "0",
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
  // A command line (a REPL prompt) is an input's size: one tight line.
  "&.cm-command-line .cm-content": { padding: "3px 0" },
  "&.cm-command-line .cm-line": { padding: "0 6px" },
  "&.cm-command-line .cm-activeLine": { background: "transparent" },
  // The placeholder never widens the document: long lines scroll sideways
  // (no wrap by default), so a placeholder sized to its text gave an EMPTY
  // editor a horizontal scrollbar (Wrench's Immediate prompt). `width: 0`
  // makes its intrinsic contribution nothing, so the content box keeps the
  // scroller's width; `min-width: 100%` then resolves against that final
  // width (a cyclic percentage min-size counts as zero while sizing), and a
  // text too long for it ends in an ellipsis. Under line wrapping it wraps
  // within the same box instead. Typed text still scrolls as before.
  ".cm-placeholder": {
    color: "rgb(var(--c-fg) / 0.4)",
    display: "inline-block",
    verticalAlign: "top",
    pointerEvents: "none",
    boxSizing: "border-box",
    width: "0",
    minWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // Line-number gutter (opt-in via CodeEditor.lineNumbers()).
  ".cm-gutters": {
    background: "transparent",
    color: "rgb(var(--c-fg) / 0.4)",
    border: "none",
    borderRight: "1px solid rgb(var(--c-fg) / 0.12)",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 10px", minWidth: "28px" },
  ".cm-activeLineGutter": {
    background: "rgb(var(--c-fg) / 0.04)",
    color: "rgb(var(--c-fg) / 0.75)",
  },
  // Breakpoint gutter (opt-in via CodeEditor.breakpoints()). Each line's cell
  // toggles a breakpoint; the marks are drawn, not glyph characters.
  ".cm-breakpoint-gutter .cm-gutterElement": {
    width: "16px",
    padding: "0 2px",
    cursor: "var(--cursor-pointer)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  ".cm-breakpoint-gutter .cm-gutterElement:hover .cm-breakpoint-spot": {
    background: "rgb(var(--c-danger) / 0.3)",
  },
  ".cm-breakpoint-spot": {
    position: "relative",
    width: "10px",
    height: "10px",
    borderRadius: "50%",
  },
  ".cm-breakpoint-spot.cm-breakpoint-set, .cm-breakpoint-gutter .cm-gutterElement:hover .cm-breakpoint-spot.cm-breakpoint-set":
    { background: "rgb(var(--c-danger))" },
  ".cm-breakpoint-spot.cm-breakpoint-current::after": {
    content: '""',
    position: "absolute",
    inset: "-2px",
    background: "rgb(var(--c-accent))",
    mask: `url("${executionIconUrl}") center / contain no-repeat`,
    WebkitMask: `url("${executionIconUrl}") center / contain no-repeat`,
  },
  // Lightbulb gutter (opt-in via CodeEditor.codeActions()): a click opens
  // the line's code actions. Drawn with the pixelarticons glyph as a mask.
  ".cm-code-action-gutter .cm-gutterElement": {
    width: "14px",
    padding: "0 1px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  ".cm-code-action-bulb": {
    width: "12px",
    height: "12px",
    cursor: "var(--cursor-pointer)",
    background: "rgb(var(--c-warn))",
    mask: `url("${lightbulbIconUrl}") center / contain no-repeat`,
    WebkitMask: `url("${lightbulbIconUrl}") center / contain no-repeat`,
  },
  ".cm-code-action-bulb:hover": { background: "rgb(var(--c-accent))" },
  // The line a stopped program resumes at (CodeEditor.executionLine()).
  ".cm-execution-line, .cm-execution-line.cm-activeLine": {
    background: "rgb(var(--c-accent) / 0.2)",
  },
  // Find/replace panel: CodeMirror's own DOM, which the toolkit doesn't own —
  // dress it in the OS chrome (inputs/buttons inherit base.css's faces).
  ".cm-panels": {
    background: "var(--bg-window)",
    color: "rgb(var(--c-fg))",
    fontFamily: "'VT323', monospace",
    fontSize: "14px",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid rgb(var(--c-accent) / 0.3)" },
  ".cm-panel.cm-search": { padding: "6px 28px 6px 8px" },
  ".cm-panel.cm-search label": { fontSize: "inherit", cursor: "var(--cursor-pointer)" },
  // CodeMirror paints the panel's close control as a literal "×". Mask that
  // glyph out and use the same pixelart close icon as the rest of the chrome.
  ".cm-panel.cm-search [name=close]": {
    color: "transparent",
    fontSize: "0",
    lineHeight: "0",
    width: "16px",
    height: "16px",
    padding: "0",
    border: "none",
    overflow: "hidden",
    backgroundColor: "rgb(var(--c-fg) / 0.6)",
    backgroundImage: "none",
    mask: `url("${closeIconUrl}") center / contain no-repeat`,
    WebkitMask: `url("${closeIconUrl}") center / contain no-repeat`,
    cursor: "var(--cursor-pointer)",
  },
  // CodeMirror gives its panel controls their own light faces (.cm-textfield is
  // white, .cm-button a grey gradient) that out-specify the adopted base
  // sheet, so mirror the OS input/button faces here.
  ".cm-textfield": {
    fontFamily: "'VT323', monospace",
    fontSize: "14px",
    letterSpacing: "0.03em",
    color: "rgb(var(--c-fg) / 0.9)",
    background: "var(--bg-input)",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    borderRadius: "0",
    padding: "4px 6px",
  },
  ".cm-button": {
    fontFamily: "'VT323', monospace",
    fontSize: "14px",
    letterSpacing: "0.05em",
    lineHeight: "18px",
    color: "rgb(var(--c-fg) / 0.9)",
    background: "var(--bg-button)",
    backgroundImage: "none",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    borderRadius: "0",
    padding: "3px 12px",
    cursor: "var(--cursor-pointer)",
    textTransform: "none",
  },
  ".cm-button:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  ".cm-button:active": { background: "rgb(var(--c-accent) / 0.18)", backgroundImage: "none" },
  ".cm-searchMatch": { background: "rgb(var(--c-warn) / 0.3)" },
  ".cm-searchMatch.cm-searchMatch-selected": { background: "rgb(var(--c-accent) / 0.45)" },
  ".cm-selectionMatch": { background: "rgb(var(--c-accent) / 0.15)" },
  // Tooltips (completion popup + lint hover). CodeMirror ships a light
  // #f6f6f6 face with a hairline border; both out-specify the adopted base
  // sheet because they're CM's own injected rules on its own DOM.
  ".cm-tooltip": {
    background: "var(--bg-window)",
    color: "rgb(var(--c-fg) / 0.9)",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    borderRadius: "0",
    fontFamily: "'VT323', monospace",
    fontSize: "14px",
    boxShadow: "2px 2px 0 rgb(var(--c-fg) / 0.15)",
  },
  ".cm-tooltip.cm-tooltip-arrow:before, .cm-tooltip.cm-tooltip-arrow:after": {
    borderTopColor: "transparent",
    borderBottomColor: "transparent",
  },
  ".cm-tooltip-autocomplete > ul": {
    fontFamily: "'VT323', monospace",
    fontSize: "14px",
    maxHeight: "14em",
  },
  ".cm-tooltip-autocomplete > ul > li": {
    padding: "2px 8px",
    color: "rgb(var(--c-fg) / 0.9)",
    cursor: "var(--cursor-pointer)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    background: "rgb(var(--c-accent) / 0.25)",
    color: "rgb(var(--c-fg))",
  },
  ".cm-completionLabel": { letterSpacing: "0.03em" },
  ".cm-completionMatchedText": {
    textDecoration: "none",
    fontWeight: "700",
    color: "rgb(var(--c-accent))",
  },
  ".cm-completionDetail": {
    fontStyle: "normal",
    marginLeft: "1em",
    color: "rgb(var(--c-fg) / 0.5)",
  },
  // A highlighted row's documentation (a completion option's `info`).
  ".cm-tooltip.cm-completionInfo": {
    padding: "4px 8px",
    maxWidth: "22em",
    whiteSpace: "pre-wrap",
    lineHeight: "1.2",
  },
  // Lint. CM draws its squiggle and gutter dot from inline SVG data URLs with
  // #d11 / #d70 baked into the markup, and a data URL can't read a CSS
  // custom property — so replace both with token-driven CSS rather than
  // trying to recolor them.
  // Procedure separators: an inset rule, so a separated line keeps its height.
  ".cm-line.cm-separator": { boxShadow: "inset 0 1px 0 rgb(var(--c-fg) / 0.22)" },
  // A debugger's data tip, under the expression the pointer rests on.
  ".cm-data-tip": {
    position: "absolute",
    zIndex: "10",
    pointerEvents: "none",
    background: "var(--bg-window)",
    color: "rgb(var(--c-fg))",
    border: "1px solid rgb(var(--c-fg) / 0.35)",
    boxShadow: "2px 2px 0 rgb(var(--c-fg) / 0.15)",
    padding: "1px 6px",
    whiteSpace: "pre",
    maxWidth: "40em",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // A documentation tip wraps; its detail paragraph is dimmer, and its link
  // is the one part of a tip that takes the pointer.
  // It takes the pointer, so the pointer can reach its link.
  ".cm-data-tip.cm-data-tip-doc": {
    whiteSpace: "pre-wrap",
    padding: "3px 8px",
    pointerEvents: "auto",
  },
  ".cm-data-tip-detail": { color: "rgb(var(--c-fg) / 0.75)", marginTop: "2px" },
  // Its own line even under a headline with no detail ("class Calc").
  ".cm-data-tip-link": {
    pointerEvents: "auto",
    display: "block",
    width: "fit-content",
    marginTop: "3px",
    color: "rgb(var(--c-accent))",
    textDecoration: "underline",
    cursor: "var(--cursor-pointer)",
  },
  // Fold gutter (opt-in via CodeEditor.foldRanges()): a drawn chevron, not a
  // glyph character — down while open, right while folded.
  ".cm-foldGutter .cm-gutterElement": {
    width: "12px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "var(--cursor-pointer)",
  },
  ".cm-fold-marker": {
    width: "6px",
    height: "6px",
    borderRight: "1.5px solid rgb(var(--c-fg) / 0.45)",
    borderBottom: "1.5px solid rgb(var(--c-fg) / 0.45)",
    transform: "translateY(-2px) rotate(45deg)",
  },
  ".cm-fold-marker.cm-fold-closed": { transform: "translateX(-1px) rotate(-45deg)" },
  ".cm-foldGutter .cm-gutterElement:hover .cm-fold-marker": {
    borderColor: "rgb(var(--c-accent))",
  },
  // The folded text's stand-in: three drawn dots in a bordered pill.
  ".cm-foldPlaceholder": {
    display: "inline-block",
    width: "18px",
    height: "0.9em",
    margin: "0 2px",
    verticalAlign: "middle",
    border: "1px solid rgb(var(--c-fg) / 0.35)",
    background:
      "radial-gradient(circle, rgb(var(--c-fg) / 0.7) 1px, transparent 1.5px) 1px 50% / 5px 5px repeat-x",
    cursor: "var(--cursor-pointer)",
  },
  // Bookmarks: a tinted line with an accent bar at its left edge. Drawn as a
  // background so it composes with a separator's inset rule.
  ".cm-line.cm-bookmark": {
    backgroundImage:
      "linear-gradient(to right, rgb(var(--c-accent)) 0 3px, rgb(var(--c-accent) / 0.12) 3px)",
  },
  ".cm-lintRange": { backgroundImage: "none" },
  ".cm-lintRange-error": { textDecoration: "underline wavy rgb(var(--c-warn))" },
  ".cm-lintRange-warning": { textDecoration: "underline wavy rgb(var(--c-accent))" },
  ".cm-lintRange-info": { textDecoration: "underline dotted rgb(var(--c-fg) / 0.6)" },
  ".cm-lint-marker": {
    width: "0.7em",
    height: "0.7em",
    margin: "0.25em auto",
    borderRadius: "50%",
    content: "''",
    backgroundImage: "none",
  },
  ".cm-lint-marker-error": { background: "rgb(var(--c-warn))" },
  ".cm-lint-marker-warning": { background: "rgb(var(--c-accent))" },
  ".cm-lint-marker-info": { background: "rgb(var(--c-fg) / 0.5)" },
  ".cm-tooltip-lint": { padding: "4px 8px" },
  // Signature help: every overload on its own line, the matching one at full
  // strength with the parameter being typed marked, its documentation under
  // them.
  ".cm-tooltip.cm-signature-help": {
    padding: "3px 8px",
    maxWidth: "40em",
    whiteSpace: "pre-wrap",
    lineHeight: "1.2",
  },
  ".cm-signature": { color: "rgb(var(--c-fg) / 0.55)" },
  ".cm-signature.cm-signature-active": { color: "rgb(var(--c-fg))" },
  ".cm-signature-param-active": {
    color: "rgb(var(--c-accent))",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
  ".cm-signature-doc": {
    color: "rgb(var(--c-fg) / 0.75)",
    marginTop: "3px",
    paddingTop: "3px",
    borderTop: "1px solid rgb(var(--c-fg) / 0.15)",
  },
  // Document highlight: every occurrence of the symbol under the caret. A
  // write is tinted deeper; the declaration also gets an outline.
  ".cm-symbol-highlight": { background: "rgb(var(--c-accent) / 0.16)" },
  ".cm-symbol-highlight-write": { background: "rgb(var(--c-accent) / 0.28)" },
  ".cm-symbol-highlight-declaration": {
    boxShadow: "inset 0 0 0 1px rgb(var(--c-accent) / 0.6)",
  },
  // Semantic colouring: what a name IS, drawn over the syntax colouring (a
  // syntax span inside a mark takes the mark's colour). Seven colour tokens
  // cannot give nine kinds nine hues, so hue says the kind that matters most
  // (class, method, property, field) and type/weight/line say the rest:
  // parameters and the class side (static) are italic, declarations are
  // heavier, the host's (generated bindings, `foreign`) is underlined with
  // dots, deprecated is struck through. Locals keep the plain foreground.
  ".cm-sem *": { color: "inherit", fontStyle: "inherit", fontWeight: "inherit" },
  ".cm-sem-class, .cm-sem-module": {
    color: "color-mix(in srgb, rgb(var(--c-accent)) 50%, rgb(var(--c-danger)))",
  },
  ".cm-sem-class.cm-sem-library": {
    color:
      "color-mix(in srgb, color-mix(in srgb, rgb(var(--c-accent)) 50%, rgb(var(--c-danger))) 70%, rgb(var(--c-fg)))",
  },
  ".cm-sem-method": { color: "color-mix(in srgb, rgb(var(--c-warn)) 80%, rgb(var(--c-fg)))" },
  ".cm-sem-property, .cm-sem-object": {
    color: "color-mix(in srgb, rgb(var(--c-accent)) 45%, rgb(var(--c-fg)))",
  },
  ".cm-sem-field": { color: "color-mix(in srgb, rgb(var(--c-share)) 70%, rgb(var(--c-fg)))" },
  // A name that exists only in types (a record, a type parameter, Any):
  // the class hue, in italic — no class name is italic, so it reads as a
  // type with no class behind it.
  ".cm-sem-type": {
    color: "color-mix(in srgb, rgb(var(--c-accent)) 50%, rgb(var(--c-danger)))",
    fontStyle: "italic",
  },
  ".cm-sem-parameter, .cm-sem-static": { fontStyle: "italic" },
  ".cm-sem-declaration.cm-sem-class, .cm-sem-declaration.cm-sem-method, .cm-sem-declaration.cm-sem-property":
    { fontWeight: "650" },
  ".cm-sem-binding": {
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
    textDecorationColor: "rgb(var(--c-fg) / 0.4)",
    textUnderlineOffset: "3px",
  },
  ".cm-sem-deprecated": {
    textDecorationLine: "line-through",
    textDecorationStyle: "solid",
    textDecorationColor: "rgb(var(--c-fg) / 0.6)",
  },
  // Inlay hints: smaller, dim, on a faint chip, so they never read as code.
  ".cm-inlay-hint": {
    display: "inline-block",
    margin: "0 3px 0 0",
    padding: "0 3px",
    borderRadius: "3px",
    fontSize: "0.85em",
    lineHeight: "1.3",
    color: "rgb(var(--c-fg) / 0.55)",
    background: "rgb(var(--c-fg) / 0.07)",
    fontStyle: "normal",
    fontWeight: "normal",
    userSelect: "none",
    pointerEvents: "none",
  },
  ".cm-inlay-hint-type": { margin: "0 0 0 1px" },
  // One that double-clicks into the text takes the pointer.
  ".cm-inlay-hint-writable": { pointerEvents: "auto", cursor: "var(--cursor-pointer)" },
  ".cm-diagnostic": {
    padding: "2px 0",
    borderLeft: "3px solid rgb(var(--c-fg) / 0.3)",
    paddingLeft: "6px",
    whiteSpace: "pre-wrap",
  },
  ".cm-diagnostic-error": { borderLeftColor: "rgb(var(--c-warn))" },
  ".cm-diagnostic-warning": { borderLeftColor: "rgb(var(--c-accent))" },
  ".cm-diagnostic-info": { borderLeftColor: "rgb(var(--c-fg) / 0.4)" },
});

// ── Breakpoints + execution line (Wrench W2) ────────────────────────────
// Also DATA from the app: the editor draws the marks and reports clicks, and
// never edits the set itself. Lines are 1-based and clamped like diagnostics.

class BreakpointMarker extends GutterMarker {
  constructor(
    readonly set: boolean,
    readonly current: boolean,
  ) {
    super();
  }

  override eq(other: BreakpointMarker): boolean {
    return other.set === this.set && other.current === this.current;
  }

  override toDOM(): Node {
    const spot = document.createElement("div");
    spot.className = "cm-breakpoint-spot";
    if (this.set) spot.classList.add("cm-breakpoint-set");
    if (this.current) spot.classList.add("cm-breakpoint-current");
    return spot;
  }
}

const NO_MARK = new BreakpointMarker(false, false);

class LightbulbMarker extends GutterMarker {
  constructor(readonly on: boolean) {
    super();
  }

  override eq(other: LightbulbMarker): boolean {
    return other.on === this.on;
  }

  override toDOM(): Node {
    const bulb = document.createElement("div");
    if (this.on) {
      bulb.className = "cm-code-action-bulb";
      bulb.setAttribute("aria-label", "Show code actions");
    }
    return bulb;
  }
}

const NO_BULB = new LightbulbMarker(false);
const BULB = new LightbulbMarker(true);

function clampLine(state: EditorState, line: number): number {
  return Math.min(Math.max(1, Math.floor(line) || 1), state.doc.lines);
}

// ── Signature help ──────────────────────────────────────────────────────
// DATA from the app like everything else here: the renderer never works out
// which call the caret is in. The popup is a CodeMirror tooltip so the
// editor's `tooltipSpace` keeps it inside the editor's box — flipped below
// the line or shrunk rather than clipped by the pane around it.

const setSignatureHelp = StateEffect.define<CodeEditorSignatureHelp | null>();

/** A signature's label as text runs, the active parameter marked. */
function signatureDom(help: CodeEditorSignatureHelp): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "cm-signature-help";
  dom.setAttribute("role", "tooltip");
  dom.setAttribute("aria-label", "Signature help");
  help.signatures.forEach((sig, i) => {
    const row = document.createElement("div");
    row.className = i === help.active ? "cm-signature cm-signature-active" : "cm-signature";
    let at = 0;
    sig.parameters.forEach((p, j) => {
      const start = Math.max(at, Math.min(p.start, sig.label.length));
      const end = Math.max(start, Math.min(p.end, sig.label.length));
      row.append(sig.label.slice(at, start));
      const param = document.createElement("span");
      param.className = "cm-signature-param";
      if (i === help.active && j === help.activeParameter)
        param.classList.add("cm-signature-param-active");
      param.textContent = sig.label.slice(start, end);
      row.append(param);
      at = end;
    });
    row.append(sig.label.slice(at));
    dom.append(row);
  });
  const doc = help.signatures[help.active]?.documentation;
  if (doc) {
    const para = document.createElement("div");
    para.className = "cm-signature-doc";
    para.textContent = doc;
    dom.append(para);
  }
  return dom;
}

function signatureTooltip(state: EditorState, help: CodeEditorSignatureHelp): Tooltip | null {
  if (help.signatures.length === 0) return null;
  const doc = state.doc;
  const line = doc.line(clampLine(state, help.line));
  const pos = line.from + Math.min(Math.max(0, Math.floor(help.col) - 1), line.length);
  return {
    pos,
    above: true,
    strictSide: false,
    create: () => ({ dom: signatureDom(help) }),
  };
}

const signatureField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, tr) {
    for (const e of tr.effects)
      if (e.is(setSignatureHelp)) return e.value ? signatureTooltip(tr.state, e.value) : null;
    if (tooltip && tr.docChanged) return { ...tooltip, pos: tr.changes.mapPos(tooltip.pos) };
    return tooltip;
  },
  provide: (field) => showTooltip.from(field),
});

// ── Completion + diagnostics (I1b) ──────────────────────────────────────
// Both are fed as DATA from the app (see
// sdk/platform/renderer/code-editor-contract.ts). Nothing here knows what
// Wren is, or which app is typing.

const COMPLETION_TYPE: Record<string, string> = {
  object: "namespace",
  class: "class",
  function: "function",
  property: "property",
  method: "method",
  event: "event",
};

/** True when `prefix` (a line's text up to the caret) ends inside a string
 *  literal or a line comment. Deliberately a per-line scan and not a syntax
 *  tree walk: `syntaxTree` isn't part of the vendored bundle's export surface
 *  and re-vendoring for it isn't worth a completion guard. Known gaps:
 *  block comments and Wren's triple-quoted raw strings spanning lines. */
function inLiteralOrComment(prefix: string): boolean {
  let inString = false;
  for (let i = 0; i < prefix.length; i++) {
    const ch = prefix[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "/" && prefix[i + 1] === "/") {
      return true;
    }
  }
  return inString;
}

const KEYWORDS = new Set(
  "as break class construct continue else false for foreign if import in is null return static super this true var while".split(
    " ",
  ),
);

/** The expression at `index` of `text` (one line): a name, or a dotted chain
 *  of names ending with the word at `index` — what a data tip evaluates.
 *  `this.x` and `_field` count; keywords, numbers, strings and comments do
 *  not. Returns its [start, end) in the line. Exported for tests. */
export function expressionAt(text: string, index: number): { start: number; end: number } | null {
  const word = /[A-Za-z0-9_]/;
  if (!word.test(text[index] ?? "")) {
    if (!word.test(text[index - 1] ?? "")) return null;
    index--;
  }
  let end = index;
  while (word.test(text[end] ?? "")) end++;
  let start = index;
  for (;;) {
    while (start > 0 && word.test(text[start - 1]!)) start--;
    // Take the name before a dot, as long as one is there — through its
    // subscripts (`list[0].name`).
    if (text[start - 1] === "." && text[start - 2] !== ".") {
      let k = start - 2;
      while (text[k] === "]") {
        let depth = 0;
        let open = -1;
        for (let j = k; j >= 0; j--) {
          if (text[j] === "]") depth++;
          else if (text[j] === "[" && --depth === 0) {
            open = j;
            break;
          }
        }
        if (open < 0) break;
        k = open - 1;
      }
      if (word.test(text[k] ?? "")) {
        start = k + 1;
        continue;
      }
    }
    break;
  }
  const expression = text.slice(start, end);
  if (!/^[A-Za-z_]\w*(\[[^\]]*\])*(\.[A-Za-z_]\w*(\[[^\]]*\])*)*$/.test(expression)) return null;
  if (KEYWORDS.has(expression) && expression !== "this") return null;
  if (inLiteralOrComment(text.slice(0, start))) return null;
  return { start, end };
}

/** The fold a line offers: the region of `ranges` that starts on `line`
 *  (the longest, when several do), from the end of that line to the end of
 *  its last line — or to just before that line's closing bracket, so a
 *  member folds to `foo() {…}`. Null when the line starts no region or the
 *  region is one line. Lines are 1-based and clamped. Exported for tests. */
export function foldRangeAt(
  doc: { readonly lines: number; line(n: number): { from: number; to: number; text: string } },
  ranges: readonly CodeEditorFoldRange[],
  line: number,
): { from: number; to: number } | null {
  let last = 0;
  for (const r of ranges) {
    if (Math.floor(r.from) !== line) continue;
    last = Math.max(last, Math.min(Math.floor(r.to), doc.lines));
  }
  if (last <= line) return null;
  const from = doc.line(line).to;
  const end = doc.line(last);
  const trimmed = end.text.trimEnd();
  const closing = /[}\])]$/.test(trimmed) && trimmed.trim().length === 1;
  const to = closing ? end.from + trimmed.length - 1 : end.to;
  return to > from ? { from, to } : null;
}

/** Breakpoint lines after an edit: each marked line's start mapped through
 *  the change. A line whose whole text was deleted loses its mark; marks
 *  that land on one line become one. Null when nothing moved. Exported for
 *  tests. */
export function mapBreakpointLines(
  lines: ReadonlySet<number>,
  u: Pick<ViewUpdate, "startState" | "state" | "changes">,
): Set<number> | null {
  const before = u.startState.doc;
  const after = u.state.doc;
  const next = new Set<number>();
  for (const line of lines) {
    if (line < 1 || line > before.lines) continue;
    const old = before.line(line);
    const from = u.changes.mapPos(old.from, 1);
    const to = u.changes.mapPos(old.to, -1);
    if (old.length > 0 && to <= from && u.changes.touchesRange(old.from, old.to) === true) continue;
    next.add(after.lineAt(Math.min(from, after.length)).number);
  }
  const moved = next.size !== lines.size || [...next].some((n) => !lines.has(n));
  return moved ? next : null;
}

function completionOptions(symbols: readonly CodeEditorCompletionSymbol[]) {
  return symbols.map((symbol) => ({
    label: symbol.name,
    type: COMPLETION_TYPE[symbol.kind],
    detail: symbol.detail,
    ...(symbol.info ? { info: symbol.info } : {}),
    ...(symbol.additionalEdits?.length
      ? { apply: applyWithEdits(symbol.name, symbol.additionalEdits) }
      : {}),
  }));
}

/** Accepting a completion that brings edits of its own (an import line):
 *  the word and the edits in one transaction, one undo step, the caret
 *  after the word. */
function applyWithEdits(label: string, edits: readonly CodeEditorTextEdit[]) {
  return (view: EditorView, _completion: unknown, from: number, to: number) => {
    const doc = view.state.doc;
    const at = (line: number, col: number) => {
      const l = doc.line(Math.min(Math.max(1, line), doc.lines));
      return Math.min(l.from + Math.max(0, col - 1), l.to);
    };
    const changes = view.state.changes([
      { from, to, insert: label },
      ...edits.map((e) => ({
        from: at(e.line, e.col),
        to: at(e.endLine, e.endCol),
        insert: e.text,
      })),
    ]);
    view.dispatch({
      changes,
      selection: { anchor: changes.mapPos(to, 1) },
      userEvent: "input.complete",
    });
  };
}

/** Convert the app's 1-based lines into character ranges against the LIVE
 *  document, clamping past-the-end lines to the last one — a run's errors
 *  outlive the source they were produced from. */
function toCmDiagnostics(state: EditorState, list: readonly CodeEditorDiagnostic[]) {
  const lineCount = state.doc.lines;
  return list
    .map((d) => {
      const n = Math.min(Math.max(1, Math.floor(d.line) || 1), lineCount);
      const line = state.doc.line(n);
      const message = { severity: d.severity, message: d.message };
      // A span of the line, clamped to it; an empty or inverted span falls
      // back to the line's text.
      if (d.col !== undefined && d.endCol !== undefined) {
        const from = Math.min(line.from + Math.max(0, d.col - 1), line.to);
        const to = Math.min(line.from + Math.max(0, d.endCol - 1), line.to);
        if (to > from) return { from, to, ...message };
      }
      const lead = line.text.length - line.text.trimStart().length;
      const trail = line.text.trimEnd().length;
      const hasText = trail > lead;
      return {
        from: line.from + (hasText ? lead : 0),
        to: hasText ? line.from + trail : line.to,
        ...message,
      };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

// Standalone Wren highlighting — the same StreamLanguage tokenizer used by
// the <?wren …?> nested mode, exposed as a top-level language for Script
// Editor. The tokenizer's delimiter rules harmlessly never match on pure
// Wren source (there's no <?wren or ?> in a .wren file).
const wrenLang = new LanguageSupport(StreamLanguage.define(wrenStreamParser));

// TypeScript, for showing code (Help's reference): the same small stream
// tokenizer shape as Wren's — comments, strings, template literals, numbers,
// keywords and type-like names. The bundle carries lang-javascript only
// inside lang-html, unexported; a highlighter this size beats re-vendoring.
const TS_KW =
  /^(?:import|export|from|as|type|interface|class|extends|implements|const|let|var|function|return|if|else|for|of|in|while|do|switch|case|default|break|continue|new|this|super|async|await|yield|typeof|keyof|instanceof|readonly|static|public|private|protected|abstract|declare|enum|namespace|try|catch|finally|throw|void|null|undefined|true|false|satisfies|infer|is)\b/;
const tsStreamParser: StreamParser<unknown> = {
  token(stream: StringStream) {
    if (stream.match(/^\/\/.*/)) return "comment";
    if (stream.match(/^\/\*[\s\S]*?(?:\*\/|$)/)) return "comment";
    if (stream.match(/^"(?:\\.|[^"\\])*(?:"|$)/)) return "string";
    if (stream.match(/^'(?:\\.|[^'\\])*(?:'|$)/)) return "string";
    if (stream.match(/^`(?:\\.|[^`\\])*(?:`|$)/)) return "string";
    if (stream.match(/^\d+(?:\.\d+)?\b/)) return "number";
    if (stream.match(TS_KW)) return "keyword";
    if (stream.match(/^[A-Z]\w*/)) return "typeName";
    if (stream.match(/^[A-Za-z_$][\w$]*/)) return null;
    stream.next();
    return null;
  },
};
const tsLang = new LanguageSupport(StreamLanguage.define(tsStreamParser));

// Language keys are file-shaped: 'markdown' for .md pages, 'html' for .html,
// 'wren' for .wren scripts, 'json' for JSON values (the official grammar),
// 'typescript' for .ts source.
const LANGS = {
  markdown: mdWren,
  html: htmlWren,
  wren: wrenLang,
  json: json(),
  typescript: tsLang,
};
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
/** Where a bare-word completion starts, or null when there is nothing to offer.
 *  `matchBefore` cannot see an empty prefix, so an explicit trigger (Ctrl-Space)
 *  with no identifier yet completes at the cursor; a typed prefix completes
 *  over that word. */
export function bareWordCompletionFrom(
  matched: { from: number; to: number } | null,
  pos: number,
  explicit: boolean,
): number | null {
  if (matched && matched.from !== matched.to) return matched.from;
  if (!explicit) return null;
  return pos;
}

export function createCodeEditor({
  parent,
  doc = "",
  language = null,
  onChange,
  onUserEdit,
  onSelectionChange,
  onFocus,
  readOnly = false,
  lineNumbers: showLineNumbers = false,
  wrap = false,
  completions = null,
  contextCompletions = null,
  diagnostics = [],
  separators = [],
  breakpoints = null,
  executionLine = null,
  onToggleBreakpoint,
  onBreakpointsMoved,
  dataTips = false,
  onHover,
  onCompletionChange,
  onDataTipLink,
  foldRanges = null,
  signatureHelp = null,
  highlights = [],
  semanticTokens = [],
  inlayHints = [],
  codeActions = null,
  onCodeAction,
  commandLine = false,
  placeholder = null,
  onSubmit,
  onHistory,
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
  lineNumbers?: boolean;
  /** Soft-wrap long lines; off, they scroll horizontally. */
  wrap?: boolean;
  completions?: CodeEditorCompletionScope | null;
  contextCompletions?: CodeEditorContextCompletion | null;
  diagnostics?: readonly CodeEditorDiagnostic[];
  separators?: readonly number[];
  breakpoints?: readonly number[] | null;
  executionLine?: number | null;
  onToggleBreakpoint?: (line: number) => void;
  onBreakpointsMoved?: (lines: readonly number[]) => void;
  dataTips?: boolean;
  onHover?: (hover: CodeEditorHover | null) => void;
  /** The completion list opened (true) or closed (false). */
  onCompletionChange?: (open: boolean) => void;
  onDataTipLink?: (line: number, col: number) => void;
  foldRanges?: readonly CodeEditorFoldRange[] | null;
  signatureHelp?: CodeEditorSignatureHelp | null;
  highlights?: readonly CodeEditorHighlight[];
  semanticTokens?: readonly CodeEditorSemanticToken[];
  inlayHints?: readonly CodeEditorInlayHint[];
  codeActions?: readonly number[] | null;
  onCodeAction?: (line: number, bounds: CodeEditorBounds) => void;
  /** Enter submits, Shift+Enter breaks the line, Up/Down at the first/last
   *  line step history (see CodeEditorState.commandLine). */
  commandLine?: boolean;
  placeholder?: string | null;
  onSubmit?: (document: string) => void;
  onHistory?: (direction: "previous" | "next") => void;
  extensions?: Extension[];
}) {
  const langCompartment = new Compartment();
  const roCompartment = new Compartment();
  const collabCompartment = new Compartment();
  const gutterCompartment = new Compartment();
  const wrapCompartment = new Compartment();
  const wrapping = (on: boolean) => (on ? EditorView.lineWrapping : []);
  const lintGutterCompartment = new Compartment();
  const gutter = (on: boolean) => (on ? [lineNumbers(), highlightActiveLineGutter()] : []);
  // The lint gutter reserves a ~1.4em strip even with no markers, so it is
  // only installed while there ARE markers — an editor that never diagnoses
  // (Text, Spin) stays pixel-identical.
  const lintStrip = (on: boolean) => (on ? [lintGutter()] : []);
  // Breakpoints and the execution line are read by the gutter's lineMarker;
  // replacing either reconfigures its compartment, which redraws the marks.
  const breakpointCompartment = new Compartment();
  const executionCompartment = new Compartment();
  let breakpointLines: ReadonlySet<number> | null = breakpoints ? new Set(breakpoints) : null;
  let currentLine: number | null = executionLine;
  const breakpointGutter = () =>
    breakpointLines
      ? [
          markerGutter({
            class: "cm-breakpoint-gutter",
            initialSpacer: () => NO_MARK,
            lineMarker(view, block) {
              const line = view.state.doc.lineAt(block.from).number;
              const set = breakpointLines?.has(line) ?? false;
              const current = currentLine !== null && clampLine(view.state, currentLine) === line;
              return set || current ? new BreakpointMarker(set, current) : null;
            },
            domEventHandlers: {
              mousedown(view, block) {
                onToggleBreakpoint?.(view.state.doc.lineAt(block.from).number);
                return true;
              },
            },
          }),
        ]
      : [];
  // Lightbulbs: lines the app offers code actions on. Null = no gutter.
  const codeActionCompartment = new Compartment();
  let bulbLines: ReadonlySet<number> | null = codeActions ? new Set(codeActions) : null;
  const bulbGutter = () =>
    bulbLines
      ? [
          markerGutter({
            class: "cm-code-action-gutter",
            initialSpacer: () => NO_BULB,
            lineMarker(view, block) {
              const line = view.state.doc.lineAt(block.from).number;
              return bulbLines?.has(line) ? BULB : null;
            },
            domEventHandlers: {
              mousedown(view, block, event) {
                const line = view.state.doc.lineAt(block.from).number;
                if (!bulbLines?.has(line)) return false;
                const target = event.target instanceof Element ? event.target : null;
                const box = (target ?? view.dom).getBoundingClientRect();
                onCodeAction?.(line, {
                  left: box.left,
                  top: box.top,
                  right: box.right,
                  bottom: box.bottom,
                });
                return true;
              },
            },
          }),
        ]
      : [];
  const executionHighlight = (state: EditorState) => {
    if (currentLine === null) return [];
    const line = state.doc.line(clampLine(state, currentLine));
    return [
      EditorView.decorations.of(
        Decoration.set([Decoration.line({ class: "cm-execution-line" }).range(line.from)]),
      ),
    ];
  };
  // Folding over the app's ranges. The gutter is only installed while there
  // are ranges (null = no gutter), so an editor that never folds stays
  // pixel-identical. The service reads the live list; a new list flags the
  // gutter to recompute its markers on the next update.
  const foldCompartment = new Compartment();
  let foldList: readonly CodeEditorFoldRange[] | null = foldRanges;
  let foldListChanged = false;
  const folding = () =>
    foldList
      ? [
          foldService.of((state: EditorState, lineStart: number) =>
            foldList ? foldRangeAt(state.doc, foldList, state.doc.lineAt(lineStart).number) : null,
          ),
          codeFolding({
            placeholderDOM(_view: EditorView, onclick: (event: Event) => void) {
              const pill = document.createElement("span");
              pill.className = "cm-foldPlaceholder";
              pill.setAttribute("aria-label", "folded code");
              pill.onclick = onclick;
              return pill;
            },
          }),
          foldGutter({
            markerDOM(open: boolean) {
              const mark = document.createElement("span");
              mark.className = open ? "cm-fold-marker" : "cm-fold-marker cm-fold-closed";
              return mark;
            },
            foldingChanged: () => {
              if (!foldListChanged) return false;
              foldListChanged = false;
              return true;
            },
          }),
          keymap.of(foldKeymap),
        ]
      : [];
  // A command line: its keys sit above the default keymap (Enter would break
  // the line) and below completion's Prec.highest, so an open list still
  // takes Enter and the arrows. Shift+Enter is the default Enter command.
  const commandLineCompartment = new Compartment();
  const breakLine = defaultKeymap.find((b) => b.key === "Enter")?.run;
  const historyStep = (view: EditorView, direction: "previous" | "next"): boolean => {
    const selection = view.state.selection;
    if (selection.ranges.length > 1 || !selection.main.empty) return false;
    const line = view.state.doc.lineAt(selection.main.head).number;
    if (line !== (direction === "previous" ? 1 : view.state.doc.lines)) return false;
    onHistory?.(direction);
    return true;
  };
  let commandLineOn = commandLine;
  const commandLineKeys = (on: boolean) =>
    on
      ? [
          EditorView.editorAttributes.of({ class: "cm-command-line" }),
          Prec.high(
            keymap.of([
              {
                key: "Enter",
                run: (view) => {
                  onSubmit?.(view.state.doc.toString());
                  return true;
                },
              },
              { key: "Shift-Enter", run: (view) => breakLine?.(view) ?? false },
              { key: "ArrowUp", run: (view) => historyStep(view, "previous") },
              { key: "ArrowDown", run: (view) => historyStep(view, "next") },
            ]),
          ),
        ]
      : [];
  const placeholderCompartment = new Compartment();
  const placeholderText = (text: string | null) =>
    text
      ? EditorView.decorations.of((view) =>
          view.state.doc.length
            ? Decoration.none
            : Decoration.set([
                Decoration.widget({ widget: new PlaceholderWidget(text), side: 1 }).range(0),
              ]),
        )
      : [];
  // setValue marks the transaction so loading a file doesn't look like typing.
  let suppress = false;
  // Step names for the History panel (see code-editor-history.ts).
  let historyNames: CodeEditorHistory = EMPTY_CODE_EDITOR_HISTORY;
  let pendingEditLabel: string | null = null;
  let destroyed = false;
  // The live completion vocabulary. Held in a closure the source reads on
  // every keystroke, so replacing it never reconfigures the editor.
  let scope: CodeEditorCompletionScope | null = completions;
  let placed: CodeEditorContextCompletion | null = contextCompletions;
  // Separator lines, read by the decoration function on every view update so
  // they clamp to the live document; replacing them just forces an update.
  let separatorLines: readonly number[] = separators;
  const separatorMark = Decoration.line({ class: "cm-separator" });
  const separatorDecorations = EditorView.decorations.of((v: EditorView) => {
    if (separatorLines.length === 0) return Decoration.none;
    const total = v.state.doc.lines;
    const lines = [...new Set(separatorLines.map((n) => Math.floor(n)))]
      .filter((n) => n >= 1 && n <= total)
      .sort((a, b) => a - b);
    return Decoration.set(lines.map((n) => separatorMark.range(v.state.doc.line(n).from)));
  });

  // Bookmarks: line-start marks the editor keeps in step with every edit (a
  // ViewPlugin maps them before decorations are read, so they never point at
  // a stale offset). Replacing the whole document (setValue) clears them —
  // the lines they marked are gone.
  let bookmarkSet: DecorationSet = Decoration.none;
  const bookmarkMark = Decoration.line({ class: "cm-bookmark" });
  const bookmarkPlugin = ViewPlugin.define(
    () => ({
      update(u: { docChanged: boolean; changes: Parameters<DecorationSet["map"]>[0] }) {
        if (!u.docChanged) return;
        bookmarkSet = suppress ? Decoration.none : bookmarkSet.map(u.changes);
      },
    }),
    { decorations: () => bookmarkSet },
  );
  function bookmarkStarts(): number[] {
    const starts = new Set<number>();
    const doc = view.state.doc;
    bookmarkSet.between(0, doc.length, (from: number) => {
      starts.add(doc.lineAt(from).from);
    });
    return [...starts].sort((a, b) => a - b);
  }
  function setBookmarks(starts: readonly number[]): void {
    bookmarkSet = Decoration.set(
      starts.map((from) => bookmarkMark.range(from)),
      true,
    );
    view.dispatch({});
  }
  // Document highlight: marks on the occurrences the app names, mapped
  // through every edit (like bookmarks) until the next list replaces them.
  // Replacing the whole document (setValue) clears them.
  let highlightSet: DecorationSet = Decoration.none;
  const highlightMarks = {
    declaration: Decoration.mark({
      class: "cm-symbol-highlight cm-symbol-highlight-declaration",
    }),
    write: Decoration.mark({ class: "cm-symbol-highlight cm-symbol-highlight-write" }),
    read: Decoration.mark({ class: "cm-symbol-highlight" }),
  };
  const highlightPlugin = ViewPlugin.define(
    () => ({
      update(u: { docChanged: boolean; changes: Parameters<DecorationSet["map"]>[0] }) {
        if (!u.docChanged) return;
        highlightSet = suppress ? Decoration.none : highlightSet.map(u.changes);
      },
    }),
    { decorations: () => highlightSet },
  );
  /** Deferred like diagnostics (the usual caller reacts to a caret move from
   *  inside CodeMirror's own update); clamped to the live document. */
  function applyHighlights(list: readonly CodeEditorHighlight[]): void {
    queueMicrotask(() => {
      if (destroyed) return;
      const doc = view.state.doc;
      const ranges = list
        .map((h) => {
          const n = Math.min(Math.max(1, Math.floor(h.line) || 1), doc.lines);
          const line = doc.line(n);
          const from = line.from + Math.min(Math.max(0, Math.floor(h.col) - 1), line.length);
          const to = line.from + Math.min(Math.max(0, Math.floor(h.endCol) - 1), line.length);
          return to > from ? highlightMarks[h.kind].range(from, to) : null;
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);
      highlightSet = Decoration.set(ranges, true);
      view.dispatch({});
    });
  }
  // Semantic tokens and inlay hints: the same shape as highlights — the
  // app's list, mapped through every edit until the next list replaces it.
  // A long module has thousands of tokens, so marks are shared per class
  // name, and a list arriving while typing replaces the mapped one in one
  // dispatch.
  let semanticSet: DecorationSet = Decoration.none;
  let hintSet: DecorationSet = Decoration.none;
  const semanticMarks = new Map<string, Decoration>();
  const semanticMark = (t: CodeEditorSemanticToken): Decoration => {
    let cls = `cm-sem cm-sem-${t.type}`;
    for (const m of t.modifiers) cls += ` cm-sem-${m}`;
    let mark = semanticMarks.get(cls);
    if (!mark) semanticMarks.set(cls, (mark = Decoration.mark({ class: cls })));
    return mark;
  };
  const semanticPlugin = ViewPlugin.define(
    () => ({
      update(u: { docChanged: boolean; changes: Parameters<DecorationSet["map"]>[0] }) {
        if (!u.docChanged) return;
        semanticSet = suppress ? Decoration.none : semanticSet.map(u.changes);
        hintSet = suppress ? Decoration.none : hintSet.map(u.changes);
      },
    }),
    { decorations: () => semanticSet },
  );
  const hintPlugin = ViewPlugin.define(() => ({}), { decorations: () => hintSet });
  /** A 1-based line and column's offset, clamped to the live document. */
  function clampedOffset(line: number, col: number): number {
    const doc = view.state.doc;
    const n = Math.min(Math.max(1, Math.floor(line) || 1), doc.lines);
    const at = doc.line(n);
    return at.from + Math.min(Math.max(0, Math.floor(col) - 1), at.length);
  }
  /** Deferred like highlights (the usual caller answers an edit). */
  function applySemanticTokens(list: readonly CodeEditorSemanticToken[]): void {
    queueMicrotask(() => {
      if (destroyed) return;
      const ranges = [];
      for (const t of list) {
        const from = clampedOffset(t.line, t.col);
        const to = clampedOffset(t.line, t.endCol);
        if (to > from) ranges.push(semanticMark(t).range(from, to));
      }
      semanticSet = Decoration.set(ranges, true);
      view.dispatch({});
    });
  }
  function applyInlayHints(list: readonly CodeEditorInlayHint[]): void {
    queueMicrotask(() => {
      if (destroyed) return;
      hintSet = Decoration.set(
        list.map((h) =>
          Decoration.widget({
            widget: new InlayHintWidget(h.label, h.kind, h.insert),
            // A parameter's name sits before its argument with the caret
            // after it; a type sits after its name with the caret before it.
            side: h.kind === "parameter" ? -1 : 1,
          }).range(clampedOffset(h.line, h.col)),
        ),
        true,
      );
      view.dispatch({});
    });
  }
  function applySignatureHelp(help: CodeEditorSignatureHelp | null): void {
    // Deferred: the app answers a keystroke from inside CM's update.
    queueMicrotask(() => {
      if (!destroyed) view.dispatch({ effects: setSignatureHelp.of(help) });
    });
  }

  // Breakpoints follow the text: an edit maps each marked line's start
  // through the change. A line whose whole text was deleted loses its mark;
  // two marks that land on one line become one.
  function mapBreakpoints(u: ViewUpdate): void {
    if (!breakpointLines || breakpointLines.size === 0) return;
    const next = mapBreakpointLines(breakpointLines, u);
    if (!next) return;
    breakpointLines = next;
    applyBreakpoints();
    onBreakpointsMoved?.([...next].sort((a, b) => a - b));
  }

  // Data tips: after the pointer rests on an expression, report it; show the
  // app's answer (setDataTip) under it while the pointer stays there.
  let hoverOn = dataTips;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let hovered: (CodeEditorHover & { from: number }) | null = null;
  let tipEl: HTMLElement | null = null;
  function hideTip(): void {
    tipEl?.remove();
    tipEl = null;
  }
  function leaveHover(): void {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    hideTip();
    if (!hovered) return;
    hovered = null;
    onHover?.(null);
  }
  function hoverAt(x: number, y: number): void {
    const pos = view.posAtCoords({ x, y });
    const line = pos === null ? null : view.state.doc.lineAt(pos);
    const found = line && pos !== null ? expressionAt(line.text, pos - line.from) : null;
    if (!line || !found) {
      leaveHover();
      return;
    }
    const expression = line.text.slice(found.start, found.end);
    const col = found.start + 1;
    if (
      hovered &&
      hovered.line === line.number &&
      hovered.col === col &&
      hovered.expression === expression
    )
      return;
    hideTip();
    hovered = { expression, line: line.number, col, from: line.from + found.start };
    onHover?.({ expression, line: line.number, col });
  }
  function showTip(tip: CodeEditorDataTip | null): void {
    hideTip();
    if (!tip || !hovered || tip.line !== hovered.line || tip.col !== hovered.col) return;
    const at = view.coordsAtPos(hovered.from);
    if (!at) return;
    const box = view.dom.getBoundingClientRect();
    tipEl = document.createElement("div");
    tipEl.className = "cm-data-tip";
    tipEl.textContent = tip.text;
    if (tip.detail || tip.link) tipEl.classList.add("cm-data-tip-doc");
    if (tip.detail) {
      const detail = document.createElement("div");
      detail.className = "cm-data-tip-detail";
      detail.textContent = tip.detail;
      tipEl.appendChild(detail);
    }
    if (tip.link) {
      const { line, col } = tip;
      const link = document.createElement("div");
      link.className = "cm-data-tip-link";
      link.setAttribute("role", "link");
      link.textContent = tip.link;
      // pointerdown, not click: the editor's own mousedown observer hides
      // the tip before a click could land.
      link.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // Report first: ending the hover tells the app the tip is gone.
        onDataTipLink?.(line, col);
        leaveHover();
      });
      tipEl.appendChild(link);
      // Leaving the tip for anywhere but the text ends the hover; back over
      // the text, the text's own pointer tracking takes over.
      tipEl.addEventListener("mouseleave", (event) => {
        const to = event.relatedTarget;
        if (!(to instanceof Node) || !view.contentDOM.contains(to)) leaveHover();
      });
    }
    tipEl.style.left = `${Math.round(at.left - box.left)}px`;
    tipEl.style.top = `${Math.round(at.bottom - box.top + 2)}px`;
    view.dom.appendChild(tipEl);
  }
  /** The selection when it is on one line, else the expression at the caret. */
  function expressionAtCaret(): string {
    const range = view.state.selection.main;
    const doc = view.state.doc;
    if (!range.empty) {
      const text = doc.sliceString(range.from, range.to);
      return text.includes("\n") ? "" : text.trim();
    }
    const line = doc.lineAt(range.head);
    const found = expressionAt(line.text, range.head - line.from);
    return found ? line.text.slice(found.start, found.end) : "";
  }

  function jumpTo(from: number): void {
    view.dispatch({ selection: { anchor: from }, scrollIntoView: true });
    view.focus();
  }

  /** Where the app's context completions start, when the caret is at
   *  their place: on their line, past their column, a word typed since. */
  function placedFrom(state: EditorState, pos: number): number | null {
    if (!placed || placed.options.length === 0) return null;
    const line = state.doc.lineAt(pos);
    if (line.number !== placed.line) return null;
    const from = line.from + placed.col - 1;
    if (from > pos || from < line.from) return null;
    const typed = state.sliceDoc(from, pos);
    return (placed.inString ? /^\w*$/ : /^"?\w*$/).test(typed) ? from : null;
  }

  function completionSource(context: CompletionContext): CompletionResult | null {
    const line = context.state.doc.lineAt(context.pos);
    const at = placedFrom(context.state, context.pos);
    const own =
      at === null || !placed
        ? []
        : placed.options.map((o, i) => ({
            label: o.label,
            type: o.kind === "key" ? "property" : "enum",
            ...(o.detail ? { detail: o.detail } : {}),
            ...(o.apply ? { apply: o.apply } : {}),
            // Ahead of the scope's names, in the order the app gave them
            // (an enum's declared order, not the alphabet's).
            boost: Math.max(1, 99 - i),
          }));
    if (at !== null && placed?.exclusive) {
      return { from: at, options: own, validFor: placed.inString ? /^\w*$/ : /^"?\w*$/ };
    }
    if (!scope || scope.symbols.length === 0) {
      return at === null ? null : { from: at, options: own, validFor: /^"?\w*$/ };
    }
    if (inLiteralOrComment(line.text.slice(0, context.pos - line.from))) {
      return at === null ? null : { from: at, options: own, validFor: /^"?\w*$/ };
    }

    // A dotted chain: `Contacts.`, `Forms.Card.`, `this.name.`, through
    // subscripts (`controls[0].`) and calls (`b.text("OK").`).
    const member = context.matchBefore(
      /[A-Za-z_]\w*(?:\[[^[\]]*\])*(?:\.[A-Za-z_]\w*(?:\([^()]*\))?(?:\[[^[\]]*\])*)*\.\w*$/,
    );
    if (member) {
      const dot = member.text.lastIndexOf(".");
      const chain = completionChain(member.text.slice(0, dot));
      const members = completionMembersAt(scope, chain, line.number);
      if (!members) return null;
      return {
        from: member.from + dot + 1,
        options: members.map((m) => ({
          label: m.name,
          type: COMPLETION_TYPE[m.kind],
          detail: m.detail,
          ...(m.info ? { info: m.info } : {}),
        })),
        validFor: /^\w*$/,
      };
    }

    const word = context.matchBefore(/[A-Za-z_]\w*$/);
    const from = bareWordCompletionFrom(
      word ? { from: word.from, to: word.to } : null,
      context.pos,
      context.explicit,
    );
    if (from === null) {
      return at === null ? null : { from: at, options: own, validFor: /^"?\w*$/ };
    }
    // The argument's values lead the names in scope, from the same word.
    const lead = at === from ? own : [];
    if (at !== null && at !== from) return { from: at, options: own, validFor: /^"?\w*$/ };
    return {
      from,
      options: [...lead, ...completionOptions(completionSymbolsAt(scope, line.number))],
      validFor: /^\w*$/,
    };
  }

  // CodeMirror binds Enter to acceptCompletion for us (completionKeymap at
  // Prec.highest). Tab is ours: reuse that same command rather than a second
  // copy of the accept logic, and keep it ahead of indentWithTab — it returns
  // false with no popup open, so Tab still indents.
  const acceptCompletion = completionKeymap.find((b) => b.key === "Enter")?.run;
  // Escape's binding is closeCompletion (false with no list open): the
  // program's Escape closes the list through it, before a dialog's Escape.
  const closeCompletionCommand = completionKeymap.find((b) => b.key === "Escape")?.run;
  // Ctrl-Space's binding is startCompletion (the bundle does not export it).
  const startCompletionCommand = completionKeymap.find((b) => b.key === "Ctrl-Space")?.run;
  /** Whether the completion list is showing: the list is a tooltip of the
   *  editor's own, reported on each update that opens or closes it. */
  let completionOpen = false;
  const completionShowing = () => view.dom.querySelector(".cm-tooltip-autocomplete") !== null;

  /** Deferred by a microtask: the usual caller is "clear the marks on the
   *  next user edit", which arrives from inside CM's own updateListener —
   *  dispatching there throws "Calls to EditorView.update are not allowed
   *  while an update is in progress". Reading `view.state` inside the
   *  microtask also means the clamp runs against the POST-edit document. */
  function applyDiagnostics(list: readonly CodeEditorDiagnostic[]): void {
    queueMicrotask(() => {
      if (destroyed) return;
      view.dispatch({ effects: lintGutterCompartment.reconfigure(lintStrip(list.length > 0)) });
      view.dispatch(setDiagnostics(view.state, toCmDiagnostics(view.state, list)));
    });
  }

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
        closeBrackets(),
        indentOnInput(),
        search({ top: true }),
        // `icons: false` — CM's completion icons are CSS `content` glyph
        // CHARACTERS, which the project's icon rule forbids; the `type` on
        // each option still drives the a11y role.
        autocompletion({ icons: false, override: [completionSource] }),
        // Popups (completion, its info panel, lint) stay inside the editor's
        // own box. CodeMirror otherwise treats the whole viewport as free
        // space, opens a completion list below a line near the bottom, and
        // the pane hosting the editor (a split, a dialog field) clips it to
        // nothing. Told the editor's rect, it flips above or shrinks.
        // A command line is one line tall, so its popups take the space of
        // the pane that clips it (a Console: over its output) instead.
        tooltips({
          tooltipSpace: (view) =>
            commandLineOn ? clippingSpace(view.dom) : view.dom.getBoundingClientRect(),
        }),
        breakpointCompartment.of(breakpointGutter()),
        codeActionCompartment.of(bulbGutter()),
        executionCompartment.of([]),
        lintGutterCompartment.of(lintStrip(diagnostics.length > 0)),
        separatorDecorations,
        bookmarkPlugin,
        highlightPlugin,
        semanticPlugin,
        hintPlugin,
        signatureField,
        gutterCompartment.of(gutter(showLineNumbers)),
        foldCompartment.of(folding()),
        commandLineCompartment.of(commandLineKeys(commandLine)),
        placeholderCompartment.of(placeholderText(placeholder)),
        wrapCompartment.of(wrapping(wrap)),
        // Tab-routing instrument (see sdk/platform/tab-routing-debug.ts): logs
        // whether a Tab press survived the window-capture broker and reached
        // the editor's own DOM at all. An OBSERVER, not a handler: CodeMirror
        // only consults `domEventHandlers` for events its own keymap left
        // unhandled, so a handler here is silent for exactly the keys worth
        // tracing. Observers always run and never consume.
        EditorView.domEventObservers({
          mousemove: (event) => {
            if (!hoverOn) return;
            // Resting on the tip itself (reaching for its link) keeps it.
            if (tipEl && event.target instanceof Node && tipEl.contains(event.target)) {
              if (hoverTimer) clearTimeout(hoverTimer);
              hoverTimer = null;
              return;
            }
            if (hoverTimer) clearTimeout(hoverTimer);
            const { clientX, clientY } = event;
            hoverTimer = setTimeout(() => {
              hoverTimer = null;
              if (!destroyed) hoverAt(clientX, clientY);
            }, 350);
          },
          // A right-click outside the selection moves the caret there first,
          // so a context menu acts on what was clicked (as VS Code does).
          contextmenu: (event) => {
            leaveHover();
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos === null) return;
            const inside = view.state.selection.ranges.some(
              (r) => !r.empty && pos >= r.from && pos <= r.to,
            );
            if (!inside) view.dispatch({ selection: { anchor: pos } });
          },
          mouseleave: (event) => {
            // Onto the tip (reaching for its link) is not leaving.
            const to = event.relatedTarget;
            if (tipEl && to instanceof Node && tipEl.contains(to)) {
              if (hoverTimer) clearTimeout(hoverTimer);
              hoverTimer = null;
              return;
            }
            leaveHover();
          },
          mousedown: (event) => {
            if (tipEl && event.target instanceof Node && tipEl.contains(event.target)) return;
            leaveHover();
          },
          scroll: () => leaveHover(),
        }),
        EditorView.domEventObservers({
          keydown: (event) => {
            leaveHover();
            if (event.key === "Tab" || event.key === "Escape")
              tabDbg("cm", {
                key: event.key,
                shift: event.shiftKey,
                defaultPrevented: event.defaultPrevented,
              });
          },
        }),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...(acceptCompletion ? [{ key: "Tab", run: acceptCompletion }] : []),
          indentWithTab,
        ]),
        syntaxHighlighting(highlightStyle),
        baseTheme,
        langCompartment.of(LANGS[language as LangKey] || []),
        roCompartment.of(EditorState.readOnly.of(readOnly)),
        collabCompartment.of([]),
        ...extensions,
        EditorView.updateListener.of((u) => {
          // Shadow CodeMirror's history with step names before anyone hears
          // about the change, so a reader of history() sees this update.
          const undid = u.transactions.some((tr) => tr.isUserEvent("undo"));
          const redid = u.transactions.some((tr) => tr.isUserEvent("redo"));
          let named: string | null = null;
          for (const tr of u.transactions) {
            named = codeEditorEditLabel((event) => tr.isUserEvent(event)) ?? named;
          }
          const nextHistory = trackCodeEditorHistory(historyNames, {
            undoDepth: undoDepth(u.state),
            redoDepth: redoDepth(u.state),
            direction: undid ? "undo" : redid ? "redo" : null,
            label: pendingEditLabel ?? named ?? "Edit",
          });
          if (u.docChanged) {
            pendingEditLabel = null;
            leaveHover();
          }
          historyNames = nextHistory;
          if (u.docChanged && !suppress) {
            mapBreakpoints(u);
            // Local user edit = a transaction with a CM "input", "delete",
            // "undo", or "redo" userEvent. Remote applies from y-codemirror's
            // ySync dispatch carry no userEvent (just a ySyncAnnotation), so
            // they don't count — that's what keeps the dirty flag clean
            // during collab.
            if (
              onUserEdit &&
              u.transactions.some(
                (tr) =>
                  tr.isUserEvent("input") ||
                  tr.isUserEvent("delete") ||
                  tr.isUserEvent("undo") ||
                  tr.isUserEvent("redo"),
              )
            ) {
              onUserEdit();
            }
            if (onChange) onChange(view.state.doc.toString());
          }
          if (u.selectionSet && onSelectionChange) onSelectionChange();
          if (u.focusChanged && view.hasFocus && onFocus) onFocus();
          const open = completionShowing();
          if (open !== completionOpen) {
            completionOpen = open;
            onCompletionChange?.(open);
          }
        }),
      ],
    }),
  });

  if (diagnostics.length > 0) applyDiagnostics(diagnostics);

  function applyBreakpoints(): void {
    // Deferred for the same reason as applyDiagnostics.
    queueMicrotask(() => {
      if (destroyed) return;
      view.dispatch({
        effects: [
          breakpointCompartment.reconfigure(breakpointGutter()),
          executionCompartment.reconfigure(executionHighlight(view.state)),
        ],
      });
    });
  }

  function applyExecutionLine(): void {
    applyBreakpoints();
    if (currentLine === null) return;
    queueMicrotask(() => {
      if (destroyed || currentLine === null) return;
      const line = view.state.doc.line(clampLine(view.state, currentLine));
      view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    });
  }

  if (currentLine !== null) applyExecutionLine();
  if (signatureHelp) applySignatureHelp(signatureHelp);
  if (highlights.length > 0) applyHighlights(highlights);
  if (semanticTokens.length > 0) applySemanticTokens(semanticTokens);
  if (inlayHints.length > 0) applyInlayHints(inlayHints);

  return {
    view,
    /** Close the completion list; true when one was open. */
    closeCompletion: () => closeCompletionCommand?.(view) ?? false,
    getValue: () => view.state.doc.toString(),
    setValue(text: string) {
      suppress = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        // A named replace (labelNextEdit) is an undo step of its own.
        ...(pendingEditLabel ? { userEvent: PROGRAM_EDIT_EVENT } : {}),
      });
      // A replace that changed nothing must not name the next keystroke.
      pendingEditLabel = null;
      suppress = false;
    },
    /** Replace spans (1-based, end exclusive) in one transaction: one undo
     *  step, named when `label` is given, counted as the user's edit
     *  (`input.rename` — not a joinable typing event). */
    applyEdits(edits: readonly CodeEditorTextEdit[], label: string | null) {
      const doc = view.state.doc;
      const offset = (line: number, col: number) => {
        const n = Math.min(Math.max(1, Math.floor(line) || 1), doc.lines);
        const target = doc.line(n);
        return target.from + Math.min(Math.max(0, Math.floor(col) - 1), target.length);
      };
      const changes = edits
        .map((e) => ({
          from: offset(e.line, e.col),
          to: offset(e.endLine, e.endCol),
          insert: e.text,
        }))
        .sort((a, b) => a.from - b.from);
      if (label) pendingEditLabel = label;
      view.dispatch({ changes, userEvent: "input.rename" });
    },
    caretBounds() {
      const box = view.coordsAtPos(view.state.selection.main.head);
      return box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null;
    },
    focus: () => view.focus(),
    setReadOnly: (ro: boolean) =>
      view.dispatch({ effects: roCompartment.reconfigure(EditorState.readOnly.of(ro)) }),
    setLineNumbers: (on: boolean) =>
      view.dispatch({ effects: gutterCompartment.reconfigure(gutter(on)) }),
    setWrap: (on: boolean) => view.dispatch({ effects: wrapCompartment.reconfigure(wrapping(on)) }),
    setCompletions: (next: CodeEditorCompletionScope | null) => {
      scope = next;
    },
    setContextCompletions: (next: CodeEditorContextCompletion | null) => {
      const moved = !placed || !next || placed.line !== next.line || placed.col !== next.col;
      placed = next;
      // A new place under the caret opens the list by itself (a typed `"`
      // or `{`); a value refreshed in place leaves an open or dismissed
      // list alone.
      if (
        moved &&
        next &&
        !completionOpen &&
        view.hasFocus &&
        placedFrom(view.state, view.state.selection.main.head) !== null
      ) {
        startCompletionCommand?.(view);
      }
    },
    setDiagnostics: applyDiagnostics,
    setSeparators(lines: readonly number[]) {
      separatorLines = lines;
      // Deferred like diagnostics: the usual caller reacts to an edit from
      // inside CodeMirror's own update.
      queueMicrotask(() => {
        if (!destroyed) view.dispatch({});
      });
    },
    setSelection(line: number, col: number) {
      const doc = view.state.doc;
      const n = Math.min(Math.max(1, Math.floor(line) || 1), doc.lines);
      const target = doc.line(n);
      const at = target.from + Math.min(Math.max(0, Math.floor(col) - 1), target.length);
      view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
    },
    setBreakpoints: (lines: readonly number[] | null) => {
      breakpointLines = lines ? new Set(lines) : null;
      applyBreakpoints();
    },
    setExecutionLine: (line: number | null) => {
      currentLine = line;
      applyExecutionLine();
    },
    setDataTips(on: boolean) {
      hoverOn = on;
      if (!on) leaveHover();
    },
    setDataTip: showTip,
    setSignatureHelp: applySignatureHelp,
    setHighlights: applyHighlights,
    setSemanticTokens: applySemanticTokens,
    setInlayHints: applyInlayHints,
    setCodeActions(lines: readonly number[] | null) {
      const hadGutter = bulbLines !== null;
      bulbLines = lines ? new Set(lines) : null;
      // Deferred like diagnostics: the usual caller reacts to an edit.
      queueMicrotask(() => {
        if (destroyed) return;
        // A new list redraws the marks; the gutter itself only comes or goes
        // with null.
        view.dispatch({ effects: codeActionCompartment.reconfigure(bulbGutter()) });
        if (hadGutter !== (lines !== null)) view.requestMeasure();
      });
    },
    setCommandLine(on: boolean) {
      commandLineOn = on;
      view.dispatch({ effects: commandLineCompartment.reconfigure(commandLineKeys(on)) });
    },
    setPlaceholder: (text: string | null) =>
      view.dispatch({ effects: placeholderCompartment.reconfigure(placeholderText(text)) }),
    setFoldRanges(ranges: readonly CodeEditorFoldRange[] | null) {
      const hadGutter = foldList !== null;
      foldList = ranges;
      foldListChanged = true;
      // Deferred like diagnostics: the usual caller reacts to an edit.
      queueMicrotask(() => {
        if (destroyed) return;
        if (hadGutter !== (ranges !== null))
          view.dispatch({ effects: foldCompartment.reconfigure(folding()) });
        else view.dispatch({});
      });
    },
    /** Fold every innermost region (one that holds no other), so the
     *  outline stays readable: members fold, their classes stay open. */
    foldAll() {
      const doc = view.state.doc;
      const list = foldList ?? [];
      const regions = [...new Set(list.map((r) => Math.floor(r.from)))]
        .filter((n) => n >= 1 && n <= doc.lines)
        .flatMap((n) => foldRangeAt(doc, list, n) ?? []);
      const innermost = regions.filter(
        (outer) =>
          !regions.some(
            (inner) => inner !== outer && inner.from >= outer.from && inner.to <= outer.to,
          ),
      );
      if (innermost.length) view.dispatch({ effects: innermost.map((r) => foldEffect.of(r)) });
    },
    unfoldAll: () => void unfoldAll(view),
    expressionAtCaret,
    /** Toggle a bookmark on the caret's line. */
    toggleBookmark() {
      const line = view.state.doc.lineAt(view.state.selection.main.head).from;
      const starts = bookmarkStarts();
      setBookmarks(starts.includes(line) ? starts.filter((s) => s !== line) : [...starts, line]);
    },
    /** Move the caret to the next (or previous) bookmark, wrapping around. */
    gotoBookmark(forward: boolean) {
      const starts = bookmarkStarts();
      if (!starts.length) return;
      const here = view.state.doc.lineAt(view.state.selection.main.head).from;
      const next = forward
        ? (starts.find((s) => s > here) ?? starts[0]!)
        : ([...starts].reverse().find((s) => s < here) ?? starts[starts.length - 1]!);
      jumpTo(next);
    },
    clearBookmarks() {
      if (bookmarkSet.size) setBookmarks([]);
    },
    bookmarkCount: () => bookmarkStarts().length,
    openSearch: () => openSearchPanel(view),
    findNext: () => findNext(view),
    findPrevious: () => findPrevious(view),
    setLanguage: (lang: string | null) =>
      view.dispatch({ effects: langCompartment.reconfigure(LANGS[lang as LangKey] || []) }),
    // The platform collaboration registry builds this opaque extension array
    // (yCollab + undo keymap). It never crosses the retained/app boundary;
    // cast at the one point CodeMirror's Extension type is required.
    setCollab: (ext: unknown[] | null) =>
      view.dispatch({ effects: collabCompartment.reconfigure((ext ?? []) as Extension) }),
    // CM history queries / commands surfaced for the document-window menu
    // (Undo / Redo items) and any app that wants menu-driven history.
    /** The undo history's step names (the History panel). */
    history: (): CodeEditorHistory => historyNames,
    /** Name the next document change's history step (a whole-document
     *  replace the program makes, like restoring a saved version). */
    labelNextEdit: (label: string) => {
      pendingEditLabel = label;
    },
    canUndo: () => undoDepth(view.state) > 0,
    canRedo: () => redoDepth(view.state) > 0,
    undo: () => undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }),
    redo: () => redo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }),
    destroy: () => {
      destroyed = true;
      if (hoverTimer) clearTimeout(hoverTimer);
      view.destroy();
    },
  };
}
