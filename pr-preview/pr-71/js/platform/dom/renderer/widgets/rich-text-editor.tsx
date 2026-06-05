// RichTextEditor — a contenteditable WYSIWYG surface for the document apps
// (Page, later Write/Slide). HOST REALM (js/platform/dom): the browser owns the
// contenteditable element + execCommand, so this widget realizes an inert Box,
// makes it editable on mount, and hands the app an INERT controller
// (getHtml/setHtml/exec/queryState/focus/setReadOnly — strings, booleans, and
// void only; the editable element itself never crosses to the compartment).
//
// Faithful to v1 legacy/apps/page: editing via document.execCommand (the
// zero-build rich-text option), and paste sanitised to plain text so a rich
// Word/web paste can't smuggle in markup. The toolbar that drives `exec` lives
// in the APP — its buttons mousedown→preventDefault to keep the live selection
// (v1 page index.js:461), so `exec` applies execCommand to the preserved range.
// `setHtml` is suppressed so a document load never trips the dirty flag (mirrors
// CodeEditor's setValue suppress).
import { Box } from "/js/ui/primitives.ts";
import { onCleanup } from "solid";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";

/**
 * The inert control handle a realized RichTextEditor yields. Every method
 * returns a scalar or void, so the host contenteditable element never crosses
 * the realm boundary (the RichTextEditor is to a rich-text editor what BoxHandle
 * is to a box).
 */
export interface RichTextController {
  /** The current document HTML. */
  getHtml(): string;
  /** Replace the whole document (a file load); does NOT count as a user edit. */
  setHtml(html: string): void;
  /** Run a document.execCommand against the LIVE selection (bold / italic /
   *  underline / formatBlock / fontName / fontSize / foreColor / …). The app's
   *  toolbar preserves the selection (mousedown→preventDefault). */
  exec(command: string, value?: string): void;
  /** queryCommandState for a toggle command (e.g. "bold") — drives toolbar state. */
  queryState(command: string): boolean;
  /** Move keyboard focus into the editor. */
  focus(): void;
  /** Toggle read-only (contenteditable) without rebuilding. */
  setReadOnly(ro: boolean): void;
}

export interface RichTextEditorProps {
  /** Initial document HTML. */
  html?: string;
  readOnly?: boolean;
  /** Fires on every LOCAL edit (not on setHtml) with the current HTML. */
  onChange?: (html: string) => void;
  /** Fires when the selection moves while the editor is focused (toolbar refresh). */
  onSelectionChange?: () => void;
  onFocus?: () => void;
  controllerRef?: (c: RichTextController) => void;
  style?: StyleObject;
}

const HOST_STYLE: StyleObject = {
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  overflow: "auto",
  outline: "none",
};

export function RichTextEditor(props: RichTextEditorProps = {}): ElementSpec {
  let cleanup: (() => void) | null = null;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    cleanup?.();
    cleanup = null;
  });

  const host = <Box data-rich-text="" style={{ ...HOST_STYLE, ...props.style }} />;

  setMountHook(host, (el: HTMLElement) => {
    if (disposed) return;
    const built = buildEditor(el, props);
    cleanup = built.destroy;
    props.controllerRef?.(built.controller);
  });

  return host;
}

// Wire the contenteditable element + listeners, and assemble the inert
// controller. All values here are host-realm — only the frozen controller
// (scalars/void) is handed back out.
function buildEditor(
  el: HTMLElement,
  props: RichTextEditorProps,
): { controller: RichTextController; destroy: () => void } {
  const doc = el.ownerDocument;
  el.contentEditable = props.readOnly ? "false" : "true";
  el.spellcheck = false;
  if (props.html != null) el.innerHTML = props.html;

  // setHtml suppresses the change notification so a load doesn't look like typing.
  let suppress = false;
  const fireChange = (): void => {
    if (!suppress) props.onChange?.(el.innerHTML);
  };

  const onInput = (): void => fireChange();
  // Paste sanitise: insert ONLY the plain text (strip rich Word/web markup).
  const onPaste = (e: ClipboardEvent): void => {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    doc.execCommand("insertText", false, text);
  };
  const onFocus = (): void => props.onFocus?.();
  // selectionchange is document-level; only forward it while the editor is focused.
  const onSelectionChange = (): void => {
    if (doc.activeElement === el) props.onSelectionChange?.();
  };

  el.addEventListener("input", onInput);
  el.addEventListener("paste", onPaste);
  el.addEventListener("focus", onFocus);
  doc.addEventListener("selectionchange", onSelectionChange);

  const controller: RichTextController = Object.freeze({
    getHtml: () => el.innerHTML,
    setHtml: (html: string) => {
      suppress = true;
      el.innerHTML = html;
      suppress = false;
    },
    exec: (command: string, value?: string) => {
      // Focus first so the command runs against the editor's selection (v1
      // page: editor.focus(); execCommand(…)). A toolbar BUTTON already kept
      // focus (mousedown→preventDefault), so this is a no-op there; a SELECT
      // lost focus to its option menu, so this restores it before the command.
      el.focus();
      doc.execCommand(command, false, value);
      fireChange();
    },
    queryState: (command: string) => {
      try {
        return doc.queryCommandState(command);
      } catch {
        return false;
      }
    },
    focus: () => el.focus(),
    setReadOnly: (ro: boolean) => {
      el.contentEditable = ro ? "false" : "true";
    },
  });

  const destroy = (): void => {
    el.removeEventListener("input", onInput);
    el.removeEventListener("paste", onPaste);
    el.removeEventListener("focus", onFocus);
    doc.removeEventListener("selectionchange", onSelectionChange);
  };

  return { controller, destroy };
}
