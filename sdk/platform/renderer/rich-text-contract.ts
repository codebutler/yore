export interface RichTextHistory {
  readonly undo: readonly { readonly id: number; readonly label: string }[];
  /** Next redo first. */
  readonly redo: readonly { readonly id: number; readonly label: string }[];
}

// Renderer-neutral contract for the retained rich-text capability. The
// vocabulary is deliberately document-shaped: HTML is Page's persisted codec,
// while native nodes, ranges, selectors, classes, CSS, and events remain
// renderer-private.

import type { OffsetNode } from "../text-offsets.ts";
import type { Rect, StyledTextState, ThemeColor } from "./types.ts";

/** Admitted document tree shared by editing workers and host projections.
 * HTML source is parsed/sanitized at ingress; a host realizes these nodes
 * directly rather than re-importing their serialized markup. */
export interface RichTextTreeNode extends OffsetNode {
  readonly namespace: string | null;
  readonly attributes: Readonly<Record<string, string>>;
  readonly childNodes: readonly RichTextTreeNode[];
  readonly attributeNamespaces?: Readonly<Record<string, string>>;
  readonly templateContent?: RichTextTreeNode;
}

/** Structural boundary in the admitted tree. Paths index childNodes, and an
 * offset indexes UTF-16 text or a container's children. */
export interface RichTextTreePoint {
  readonly path: readonly number[];
  readonly offset: number;
}
export interface RichTextTreeSelection {
  readonly anchor: RichTextTreePoint;
  readonly focus: RichTextTreePoint;
}

/** One worker-confirmed presentation. Hosts retain this revision with geometry
 * and selection observations; they do not infer it from displayed text. */
export interface RichTextTreePresentation {
  readonly root: RichTextTreeNode;
  readonly selection: RichTextTreeSelection;
  readonly revision: number;
}

export type RichTextProfile = "word-processor";

/** Required policy for document, clipboard and remote HTML ingress. */
export interface RichTextHtmlPolicy {
  /** Elements removed outright, by HTML tag name (script, iframe, …). */
  readonly dropTags: readonly string[];
  /** Attribute-name prefixes stripped from every element (`["on"]`). */
  readonly dropAttrPrefixes: readonly string[];
  /** Attributes whose value is a URL and must pass `allowUrl`. */
  readonly urlAttrs: readonly string[];
  /** False → the ATTRIBUTE is removed; the element survives. */
  allowUrl(attr: string, url: string): boolean;
  /** True → the whole ELEMENT is removed. `attr` reads the candidate's own
   *  attributes. Runs after `dropTags` and before the attribute scrub, which
   *  is the order Page's sanitizer has always used. */
  dropElement?(tagName: string, attr: (name: string) => string | null): boolean;
}

export interface RichTextRange {
  readonly from: number;
  readonly to: number;
}

export interface RichTextSelection extends RichTextRange {
  readonly direction: "forward" | "backward" | "none";
}

export interface RichTextInputSample {
  readonly inputType: string;
  readonly data: string | null;
  readonly composing: boolean;
}

export interface RichTextPasteSample {
  readonly text: string;
  readonly html: string;
  readonly shift: boolean;
}

export type RichTextPasteVerdict =
  | "default"
  | "cancel"
  | { readonly insertText: string }
  | { readonly insertHtml: string };

export interface RichTextEmbedInfo {
  readonly id: string;
  readonly kind: "fancytext" | "clipart";
  readonly from: number;
  readonly rect: Rect;
}

export interface RichTextLinkInfo {
  readonly from: number;
  readonly to: number;
  readonly href: string;
  readonly text: string;
}

/** A request for a context menu over the editor (a right-click, or the
 *  keyboard's context-menu key). The renderer has already moved the caret to
 *  the pressed place when it fell outside the selection, so `selection` is
 *  what the menu's commands act on. Positions are client coordinates. */
export interface RichTextContextMenuSample {
  readonly clientX: number;
  readonly clientY: number;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
  readonly selection: RichTextSelection | null;
  readonly selectedText: string;
  /** The link under the pressed place, if any. */
  readonly link: RichTextLinkInfo | null;
  /** The embed under the pressed place, if any. */
  readonly embed: RichTextEmbedInfo | null;
  readonly editable: boolean;
}

export interface RichTextHtmlNode {
  readonly nodeType: number;
  readonly nodeValue: string | null;
  readonly tagName: string;
  readonly textContent: string;
  readonly childNodes: readonly RichTextHtmlNode[];
  readonly children: readonly RichTextHtmlNode[];
  readonly attrs: Readonly<Record<string, string>>;
  readonly outerHTML: string;
}

export type RichTextFormatCommand =
  | "bold"
  | "italic"
  | "underline"
  | "strikeThrough"
  | "subscript"
  | "superscript"
  | "justifyLeft"
  | "justifyCenter"
  | "justifyRight"
  | "insertUnorderedList"
  | "insertOrderedList"
  | "outdent"
  | "indent"
  | "undo"
  | "redo"
  | "cut"
  | "copy"
  | "formatBlock"
  | "fontName"
  | "fontSize"
  | "foreColor";

export interface RichTextFormatState {
  readonly active: ReadonlySet<RichTextFormatCommand>;
  readonly block: string;
}

/** A rich-text document as closed blocks of styled text: what the editor
 *  imports and exports (sdk/gui/styled-document.ts is the toolkit value). */
export type RichTextBlock =
  | { readonly kind: "paragraph"; readonly text: StyledTextState }
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly text: StyledTextState;
    }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: readonly (readonly RichTextBlock[])[];
    }
  | { readonly kind: "quote"; readonly blocks: readonly RichTextBlock[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "rule" }
  | {
      readonly kind: "table";
      readonly header: readonly StyledTextState[];
      readonly rows: readonly (readonly StyledTextState[])[];
    };

export type RichTextAction =
  | { readonly type: "read-html" }
  /** Await edits accepted before this request and return their HTML snapshot. */
  | { readonly type: "checkpoint-html"; readonly standalone?: boolean }
  | { readonly type: "checkpoint-nodes" }
  | { readonly type: "read-document" }
  | { readonly type: "set-document"; readonly blocks: readonly RichTextBlock[] }
  /** The markup with every theme colour written as the colour it paints now —
   *  for a file that leaves the desktop. */
  | { readonly type: "read-standalone-html" }
  | { readonly type: "set-html"; readonly html: string }
  /** Admit and present a document, returning its confirmed persisted HTML. */
  | { readonly type: "load-html"; readonly html: string }
  | { readonly type: "receive-html"; readonly html: string }
  | { readonly type: "read-offset-text" }
  | { readonly type: "read-plain-text" }
  | { readonly type: "history-action"; readonly action: "undo" | "redo" }
  | { readonly type: "read-history" }
  | { readonly type: "read-length" }
  | { readonly type: "read-nodes" }
  | { readonly type: "read-selection" }
  | { readonly type: "set-selection"; readonly selection: RichTextRange }
  | { readonly type: "read-selected-text" }
  | {
      readonly type: "format";
      readonly command: RichTextFormatCommand;
      readonly value?: string;
    }
  /** Colour the selection; a theme colour or a light/dark pair stays live. */
  | { readonly type: "text-color"; readonly color: ThemeColor }
  | {
      readonly type: "read-format-state";
      readonly commands: readonly RichTextFormatCommand[];
    }
  | {
      readonly type: "insert-inline";
      readonly html: string;
      readonly at?: RichTextRange;
    }
  | { readonly type: "read-link"; readonly at: number }
  | {
      readonly type: "set-link";
      readonly range: RichTextRange;
      readonly href: string | null;
      readonly text?: string;
    }
  | {
      readonly type: "set-highlights";
      readonly ranges: readonly RichTextRange[];
      readonly activeIndex: number;
    }
  | { readonly type: "clear-highlights" }
  | { readonly type: "reveal-highlight"; readonly index: number }
  | {
      readonly type: "replace-ranges";
      readonly ranges: readonly RichTextRange[];
      readonly text: string;
    }
  | { readonly type: "replace-range"; readonly range: RichTextRange; readonly text: string }
  | { readonly type: "paste-text"; readonly range: RichTextRange; readonly text: string }
  | { readonly type: "read-selected-embed" }
  | { readonly type: "read-embed-rect"; readonly embedId: string }
  | { readonly type: "read-embed-layout"; readonly embedId: string }
  | {
      readonly type: "read-embed-attribute";
      readonly embedId: string;
      readonly name: "data-text" | "data-style";
    }
  | {
      readonly type: "replace-embed";
      readonly embedId: string;
      readonly html: string;
    }
  | { readonly type: "remove-embed"; readonly embedId: string }
  | { readonly type: "select-embed"; readonly embedId: string | null }
  | {
      readonly type: "set-embed-layout";
      readonly embedId: string;
      readonly layout: "left" | "right" | "inline";
    }
  | { readonly type: "set-editable"; readonly editable: boolean }
  | { readonly type: "focus" }
  | { readonly type: "read-host-rect" }
  | { readonly type: "export-pdf" };

export type RichTextResult =
  | { readonly type: "nullable-string-task"; readonly value: Promise<string | null> }
  | { readonly type: "history"; readonly value: RichTextHistory | null }
  | { readonly type: "nodes-task"; readonly value: Promise<readonly RichTextHtmlNode[]> }
  | { readonly type: "string-task"; readonly value: Promise<string> }
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "nullable-string"; readonly value: string | null }
  | { readonly type: "number"; readonly value: number }
  | { readonly type: "nodes"; readonly value: readonly RichTextHtmlNode[] }
  | { readonly type: "document"; readonly value: readonly RichTextBlock[] }
  | { readonly type: "selection"; readonly value: RichTextSelection | null }
  | { readonly type: "format-state"; readonly value: RichTextFormatState }
  | { readonly type: "link"; readonly value: RichTextLinkInfo | null }
  | { readonly type: "embed"; readonly value: RichTextEmbedInfo | null }
  | { readonly type: "rect"; readonly value: Rect | null }
  | { readonly type: "bytes-task"; readonly value: Promise<Uint8Array> };
