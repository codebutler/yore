// CodeEditor — a CodeMirror 6 editor surface for the document apps (Text, and
// later Page/Sheet). HOST REALM (js/platform/dom): CodeMirror owns its own DOM
// (an EditorView), so this widget realizes an inert Box and, on mount, builds
// the EditorView into the realized node and hands the app an INERT controller
// (getValue/setValue/focus/undo/redo/… — strings, booleans, and void only;
// the EditorView itself never crosses to the compartment).
//
// Faithful to v1 legacy/code-editor.js — the PLAIN-text subset: editing,
// history, multi-selection, line-wrapping, and the --c-* themed surface
// (markdown/html language modes are added later for Page/Sheet). The setValue
// `suppress` flag + the onUserEdit gating (a local input/delete userEvent, not
// a programmatic/remote apply) are preserved verbatim so a "dirty" flag only
// flips on genuine user typing.
//
// CodeMirror (≈690 KB) is LAZY-loaded on first mount via a dynamic import, so
// importing pc-ui (this widget's barrel re-export) costs nothing until an editor
// actually opens. The controller therefore arrives ASYNCHRONOUSLY — the app's
// `controllerRef` fires once CM has loaded and the view is live.
import { Box } from "/js/ui/primitives.ts";
import { onCleanup } from "solid";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";

// The vendored CodeMirror bundle ships no type declarations, so its update +
// transaction shapes reach the listener untyped. These minimal local interfaces
// type the callback params we read — a structural subset CM's real types are
// assignable to (a callback taking fewer fields is assignable where one taking
// the full type is expected). No `any`, no cast.
interface CmTransaction {
  isUserEvent(event: string): boolean;
}
interface CmViewUpdate {
  docChanged: boolean;
  selectionSet: boolean;
  focusChanged: boolean;
  transactions: readonly CmTransaction[];
}

/**
 * The inert control handle a realized CodeEditor yields. Every method returns a
 * scalar or void, so the host EditorView never crosses the realm boundary (the
 * CodeEditor is to a text editor what BoxHandle is to a box).
 */
export interface CodeEditorController {
  /** The current document text. */
  getValue(): string;
  /** Replace the whole document (a file load); does NOT count as a user edit. */
  setValue(text: string): void;
  /** Move keyboard focus into the editor. */
  focus(): void;
  /** Is there an undoable change on the history stack? */
  canUndo(): boolean;
  /** Is there a redoable change on the history stack? */
  canRedo(): boolean;
  /** Undo the last change. */
  undo(): void;
  /** Redo the last undone change. */
  redo(): void;
  /** Toggle read-only without rebuilding the editor. */
  setReadOnly(ro: boolean): void;
  /** Swap the syntax-highlighting language without rebuilding the editor. */
  setLanguage(language: CodeEditorLanguage): void;
  /** The primary caret's 1-based line + column (for a statusbar readout).
   *  Returns plain numbers — no host node crosses. */
  caret(): { line: number; col: number };
}

/** Editor syntax-highlighting language; null = plain text (no highlighting). */
export type CodeEditorLanguage = "markdown" | "html" | null;

export interface CodeEditorProps {
  /** Initial document text. */
  doc?: string;
  /** Initial syntax-highlighting language (reconfigure later via the controller). */
  language?: CodeEditorLanguage;
  /** Start read-only. */
  readOnly?: boolean;
  /** Fires on EVERY document change (incl. programmatic/remote) with the new
   *  text — so save state + counts stay in sync regardless of the source. */
  onChange?: (value: string) => void;
  /** Fires ONLY on a local user edit (a CM input/delete userEvent) — drive the
   *  dirty flag here; programmatic setValue + remote applies do NOT trip it. */
  onUserEdit?: () => void;
  /** Fires when the selection changes (for a caret position readout). */
  onSelectionChange?: () => void;
  /** Fires when the editor gains focus. */
  onFocus?: () => void;
  /** Receives the inert controller once CM has loaded and the view is live. */
  controllerRef?: (c: CodeEditorController) => void;
  style?: StyleObject;
}

const HOST_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: "0",
  overflow: "hidden",
};

export function CodeEditor(props: CodeEditorProps): ElementSpec {
  // The view is built asynchronously (CM lazy-loads); guard against the window
  // closing before the import resolves, and destroy the live view on unmount —
  // onCleanup is owned by the app's mount root (RF-9), so it fires on close.
  let disposed = false;
  let destroyView: (() => void) | null = null;
  onCleanup(() => {
    disposed = true;
    destroyView?.();
    destroyView = null;
  });

  const host = <Box data-code-editor="" style={{ ...HOST_STYLE, ...props.style }} />;

  setMountHook(host, (el: HTMLElement) => {
    void buildEditor(el, props)
      .then((built) => {
        if (disposed) {
          built.destroy();
          return;
        }
        destroyView = built.destroy;
        props.controllerRef?.(built.controller);
      })
      .catch((err: unknown) => {
        console.error("[code-editor] failed to build editor", err);
      });
  });

  return host;
}

// Lazy-load CodeMirror and assemble the plain-text editor. Returns the inert
// controller + a destroy fn. All CM values are host-realm — only the frozen
// controller (scalars/void) is handed back out.
async function buildEditor(
  parent: HTMLElement,
  props: CodeEditorProps,
): Promise<{ controller: CodeEditorController; destroy: () => void }> {
  const cm = await import("/vendor/codemirror/codemirror.mjs");

  const roCompartment = new cm.Compartment();
  const langCompartment = new cm.Compartment();
  // setValue marks the transaction so loading a file doesn't look like typing.
  let suppress = false;

  // The host grammar for a language key (null = plain, no parser). markdown +
  // html are the official CM grammars (the bundle's lang-markdown / lang-html).
  const langExt = (lang: CodeEditorLanguage): unknown =>
    lang === "markdown" ? cm.markdown() : lang === "html" ? cm.html() : [];

  // Restrained, theme-aware token palette (v1 code-editor.js highlightStyle, the
  // markdown/html/common subset — no Wren). Tokens the host grammars don't emit
  // fall through to the default editor foreground.
  const highlightStyle = cm.HighlightStyle.define([
    { tag: cm.tags.keyword, color: "rgb(var(--c-accent))" },
    { tag: cm.tags.string, color: "rgb(var(--c-share))" },
    { tag: cm.tags.number, color: "rgb(var(--c-warn))" },
    { tag: cm.tags.comment, color: "rgb(var(--c-fg) / 0.5)", fontStyle: "italic" },
    { tag: cm.tags.heading, color: "rgb(var(--c-accent))", fontWeight: "bold" },
    { tag: cm.tags.strong, fontWeight: "bold" },
    { tag: cm.tags.emphasis, fontStyle: "italic" },
    { tag: cm.tags.monospace, color: "rgb(var(--c-fg) / 0.75)" },
    { tag: [cm.tags.link, cm.tags.url], color: "rgb(var(--c-accent))", textDecoration: "underline" },
    { tag: [cm.tags.tagName, cm.tags.standard(cm.tags.tagName)], color: "rgb(var(--c-accent))" },
    { tag: cm.tags.angleBracket, color: "rgb(var(--c-fg) / 0.45)" },
    { tag: cm.tags.attributeName, color: "rgb(var(--c-fg) / 0.7)" },
    { tag: cm.tags.attributeValue, color: "rgb(var(--c-share))" },
    { tag: [cm.tags.propertyName, cm.tags.className], color: "rgb(var(--c-fg) / 0.7)" },
    { tag: cm.tags.variableName, color: "rgb(var(--c-fg))" },
  ]);

  const baseTheme = cm.EditorView.theme({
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

  const view = new cm.EditorView({
    parent,
    state: cm.EditorState.create({
      doc: props.doc ?? "",
      extensions: [
        cm.history(),
        cm.drawSelection(),
        cm.dropCursor(),
        cm.EditorState.allowMultipleSelections.of(true),
        cm.rectangularSelection(),
        cm.crosshairCursor(),
        cm.highlightActiveLine(),
        cm.bracketMatching(),
        cm.indentOnInput(),
        cm.EditorView.lineWrapping,
        cm.keymap.of([...cm.defaultKeymap, ...cm.historyKeymap, cm.indentWithTab]),
        baseTheme,
        cm.syntaxHighlighting(highlightStyle),
        langCompartment.of(langExt(props.language ?? null)),
        roCompartment.of(cm.EditorState.readOnly.of(props.readOnly ?? false)),
        cm.EditorView.updateListener.of((u: CmViewUpdate) => {
          if (u.docChanged && !suppress) {
            props.onChange?.(view.state.doc.toString());
            // A local user edit is a transaction carrying a CM "input"/"delete"
            // userEvent. Programmatic setValue (suppressed above) and remote
            // ySync applies (no userEvent) don't count — that keeps the dirty
            // flag clean for non-typing changes.
            if (props.onUserEdit && u.transactions.some((tr: CmTransaction) => tr.isUserEvent("input") || tr.isUserEvent("delete"))) {
              props.onUserEdit();
            }
          }
          if (u.selectionSet) props.onSelectionChange?.();
          if (u.focusChanged && view.hasFocus) props.onFocus?.();
        }),
      ],
    }),
  });

  // Pass-through dispatch typed as exactly what view.dispatch accepts (the CM
  // bundle ships no declarations, so this annotation avoids an implicit-any on
  // the StateCommand callback param without an explicit `any` or a cast).
  const dispatch = (tr: Parameters<typeof view.dispatch>[0]): void => view.dispatch(tr);

  const controller: CodeEditorController = Object.freeze({
    getValue: () => view.state.doc.toString(),
    setValue(text: string) {
      suppress = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      suppress = false;
    },
    focus: () => view.focus(),
    canUndo: () => cm.undoDepth(view.state) > 0,
    canRedo: () => cm.redoDepth(view.state) > 0,
    undo: () => cm.undo({ state: view.state, dispatch }),
    redo: () => cm.redo({ state: view.state, dispatch }),
    setReadOnly: (ro: boolean) => view.dispatch({ effects: roCompartment.reconfigure(cm.EditorState.readOnly.of(ro)) }),
    setLanguage: (language: CodeEditorLanguage) => view.dispatch({ effects: langCompartment.reconfigure(langExt(language)) }),
    caret: () => {
      const sel = view.state.selection.main;
      const lineObj = view.state.doc.lineAt(sel.head);
      return { line: lineObj.number, col: sel.head - lineObj.from + 1 };
    },
  });

  return { controller, destroy: () => view.destroy() };
}
