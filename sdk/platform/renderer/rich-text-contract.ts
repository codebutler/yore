import type { RichTextVocabulary } from "./rich-page-vocabulary.ts";
/** One accepted edit in the rich-text history. */
export interface RichTextHistoryStep {
  /** Stable edit identifier. */
  readonly id: number;
  /** Human-readable operation label. */
  readonly label: string;
}

/** Accepted edit history, ordered for undo and redo. */
export interface RichTextHistory {
  /** Accepted undo steps, oldest first. */
  readonly undo: readonly RichTextHistoryStep[];
  /** Next redo first. */
  readonly redo: readonly RichTextHistoryStep[];
}

/** Keeps an editor's undo history in its place, for a document that is changed
 * from more than one side: Undo then takes back what was done here only. */
export interface RichTextHistoryOwner {
  /** The steps there are now. */
  history(): RichTextHistory;
  /** Undoes or redoes one step, in the document as it is by then, and resolves
   * once that is shown. With no such step it resolves at once. It has to settle:
   * the next Undo waits for it.
   *
   * `step` is the one the last edit was in when this was asked for, none if
   * there was no edit yet. What is typed while this is under way is in the
   * document by then too, in a step with a higher id, and is not what was meant. */
  act(action: "undo" | "redo", step?: RichTextHistoryStep): Promise<void>;
  /** Calls `handler` after each change of what `history` answers. */
  onChange(handler: () => void): void;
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
  /** The element's namespace URI, or null for text and document fragments. */
  readonly namespace: string | null;
  /** Element attributes by qualified name. */
  readonly attributes: Readonly<Record<string, string>>;
  /** Child nodes in document order, including text nodes. */
  readonly childNodes: readonly RichTextTreeNode[];
  /** Namespace URI for each namespaced attribute. */
  readonly attributeNamespaces?: Readonly<Record<string, string>>;
  /** The content of an HTML template element, when present. */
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

/** One change of a document tree. A path names a node by its place in each node
 * above it; the root's is empty. Of several edits each addresses the tree the
 * ones before it have made. */
export type RichTextEdit =
  /** Other letters in one text node. */
  | {
      readonly type: "text";
      readonly path: readonly number[];
      readonly from: number;
      readonly to: number;
      readonly text: string;
    }
  /** An element's attributes, all of them. */
  | {
      readonly type: "attributes";
      readonly path: readonly number[];
      readonly attributes: Readonly<Record<string, string>>;
    }
  /** Other children in one node, from one place to another. */
  | {
      readonly type: "children";
      readonly path: readonly number[];
      readonly from: number;
      readonly to: number;
      readonly children: readonly RichTextTreeNode[];
    };

/** What others changed in the document an editor shows. */
export interface RichTextChange {
  /** Which tree the edits are made in: the `at` of the state it came with. */
  readonly at: number;
  readonly edits: readonly RichTextEdit[];
  /** Where the selection comes to be: while it is still `from`, in the tree
   *  before the edits, it becomes `to`, in the tree after them. Without this,
   *  and when it has moved meanwhile, it stays at the letters it is at. */
  readonly selection?: {
    readonly from: RichTextTreeSelection;
    readonly to: RichTextTreeSelection;
  };
}

/** One worker-confirmed presentation. Hosts retain this revision with geometry
 * and selection observations; they do not infer it from displayed text. */
export interface RichTextTreePresentation {
  readonly root: RichTextTreeNode;
  readonly selection: RichTextTreeSelection;
  readonly revision: number;
  /** What changed came from others: who has scrolled away from the caret is
   * left where they read. */
  readonly fromOthers?: true;
}

/** An editor's look and commands: `word-processor` (Page's page) or
 *  `text-box` (a card's text, edited where it sits: Slide). */
export type RichTextProfile = "word-processor" | "text-box";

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
  /** The document's own vocabulary. Everything admitted, by whatever way it
   *  comes in, is made of it and of the plain elements and measures an older
   *  document may hold (`rich-text-admission.ts`); a paste is brought into the
   *  vocabulary itself (`rich-paste-normalize.ts`). Absent, only the rules
   *  above apply: no editor's policy is without it. */
  readonly vocabulary?: RichTextVocabulary;
}

/** A range of the text: character positions, `from` up to `to`. */
export interface RichTextRange {
  /** The first position (characters from the start). */
  readonly from: number;
  /** The position after the last (the same as `from` for a caret). */
  readonly to: number;
}

/** A selection: a range of the text, and which way it was made. */
export interface RichTextSelection extends RichTextRange {
  /** Which way it was made: `forward`, `backward`, or `none`. */
  readonly direction: "forward" | "backward" | "none";
}

/** An edit the user made: its kind (`insertText`, `deleteContentBackward`…), its text, and whether an input method is composing. */
export interface RichTextInputSample {
  /** What kind of input it was (`insertText`, `deleteContentBackward`, `insertParagraph`…). */
  readonly inputType: string;
  /** The text it typed, or null. */
  readonly data: string | null;
  /** Whether an input method is still composing. */
  readonly composing: boolean;
}

/** A paste: the clipboard's text and HTML, and whether Shift was held (paste as plain text). */
export interface RichTextPasteSample {
  /** The clipboard's plain text. */
  readonly text: string;
  /** The clipboard's HTML (empty when it has none). */
  readonly html: string;
  /** Whether Shift was held (paste as plain text). */
  readonly shift: boolean;
  /** True when Paste ran as a command (a menu row, the palette) and the
   *  clipboard was read as text: the HTML is empty then. A verdict of
   *  `insertHtml` cannot apply to it; `insertText` and `cancel` do. */
  readonly command?: true;
}

export type RichTextPasteVerdict =
  | "default"
  | "cancel"
  | { readonly insertText: string }
  | { readonly insertHtml: string };

/** An embed in the text: its id, what it is, its position and where it is on screen. */
export interface RichTextEmbedInfo {
  /** The embed's id. */
  readonly id: string;
  /** What it is: a `fancytext` or `clipart`. */
  readonly kind: "fancytext" | "clipart" | "picture";
  /** Its position in the text. */
  readonly from: number;
  /** Where it is on screen. */
  readonly rect: Rect;
}

/** A click on an embed: which one, and whether it was a double click. */
export interface RichTextEmbedClick extends RichTextEmbedInfo {
  /** Whether it was a double click. */
  readonly double: boolean;
}

/** A link in the text: its range, address and text. */
export interface RichTextLinkInfo {
  /** Where the link starts. */
  readonly from: number;
  /** Where it ends. */
  readonly to: number;
  /** Its address. */
  readonly href: string;
  /** Its text. */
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

/** Which formatting commands are on at the selection, and its block style. */
export interface RichTextFormatState {
  /** The commands that are on at the selection. */
  readonly active: readonly RichTextFormatCommand[];
  /** The selection's block style (`P`, `H1`, `BLOCKQUOTE`…). */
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

/** HTML and structural tree captured from one accepted editor revision. */
export interface RichTextDocumentSnapshot {
  /** HTML projection for interoperability with existing Page peers. */
  readonly html: string;
  /** Renderer-neutral admitted document tree. */
  readonly tree: RichTextTreeNode;
}

/** A document with the number its tree has in the editor that gave it, and the
 * selection in that tree. The number is another whenever the tree is, whoever
 * changed it; while text is composed, the tree is the one without it. */
export interface RichTextState extends RichTextDocumentSnapshot {
  readonly at: number;
  readonly selection: RichTextTreeSelection;
  /** The step of the undo history the last edit here is in, absent when none
   * was made. Letters typed in one go stay in one step also when others change
   * the document between two of them, which starts the history again. */
  readonly step?: RichTextHistoryStep;
}

/** A document others changed, as HTML or as its tree. */
export type RichTextReceipt =
  | { readonly html: string }
  | {
      readonly tree: RichTextTreeNode;
      /** Take the tree also when its HTML is the document's own. */
      readonly adoptEquivalentStructure?: boolean;
    };

export type RichTextAction =
  | { readonly type: "read-html" }
  /** Capture HTML, its structural tree and the selection in it from the same
   *  accepted revision. */
  | { readonly type: "checkpoint-document" }
  /** Await edits accepted before this request and return their HTML snapshot. */
  | { readonly type: "checkpoint-html"; readonly standalone?: boolean }
  /** The accepted document tree, independent of the host projection. */
  | { readonly type: "checkpoint-tree" }
  | { readonly type: "read-document" }
  | { readonly type: "set-document"; readonly blocks: readonly RichTextBlock[] }
  /** The markup with every theme colour written as the colour it paints now —
   *  for a file that leaves the desktop. */
  | { readonly type: "read-standalone-html" }
  | { readonly type: "set-html"; readonly html: string }
  /** Admit and present a document, returning its confirmed persisted HTML. */
  | { readonly type: "load-html"; readonly html: string }
  /** Admit a structural document directly, without reparsing its HTML projection. */
  | { readonly type: "load-tree"; readonly root: RichTextTreeNode }
  | { readonly type: "receive-html"; readonly html: string }
  /** Receive content made from the document `over`, only while that is what the
   *  editor holds: answered with null when it is not. */
  | {
      readonly type: "receive-over";
      readonly content: RichTextReceipt;
      readonly over: string;
    }
  /** Make others' changes where they are: answered with null, and nothing
   *  changed, when the editor holds another tree than the one they are for, or
   *  when they reach a paragraph that text is being composed in. */
  | { readonly type: "apply-change"; readonly change: RichTextChange }
  | { readonly type: "read-offset-text" }
  | { readonly type: "read-plain-text" }
  | { readonly type: "history-action"; readonly action: "undo" | "redo" }
  | { readonly type: "read-history" }
  /** Scroll to the caret, where the keyboard is in the editor. */
  | { readonly type: "reveal-caret" }
  | { readonly type: "read-length" }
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
  /** The text position at a point in the editor's own box (pixels from its
   *  left and top edges), or null when the point is outside its text. */
  | { readonly type: "read-offset-at"; readonly x: number; readonly y: number }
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
  | {
      readonly type: "paste-text";
      readonly range: RichTextRange;
      readonly text: string;
      /** The clipboard's rich form; when given it is pasted as the paste key
       *  pastes it (the session sanitizes it), and `text` is the fallback. */
      readonly html?: string;
    }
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
  /** Tab (or Shift+Tab, `backward`) in the document: true when the document
   * took it (a list item indented, a table cell left for the next), false
   * when it is the window's (focus traversal). */
  | { readonly type: "tab"; readonly backward: boolean }
  | { readonly type: "focus" }
  | { readonly type: "read-host-rect" }
  /** The document as a PDF: US letter, portrait, 36pt margins. */
  | { readonly type: "export-pdf" };

export type RichTextResult =
  | {
      readonly type: "document-snapshot-task";
      readonly value: Promise<RichTextState>;
    }
  | { readonly type: "nullable-state-task"; readonly value: Promise<RichTextState | null> }
  | { readonly type: "nullable-string-task"; readonly value: Promise<string | null> }
  | { readonly type: "history"; readonly value: RichTextHistory | null }
  | { readonly type: "tree-task"; readonly value: Promise<RichTextTreeNode> }
  | { readonly type: "string-task"; readonly value: Promise<string> }
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "nullable-string"; readonly value: string | null }
  | { readonly type: "number"; readonly value: number }
  | { readonly type: "offset"; readonly value: number | null }
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: "document"; readonly value: readonly RichTextBlock[] }
  | { readonly type: "selection"; readonly value: RichTextSelection | null }
  | { readonly type: "format-state"; readonly value: RichTextFormatState }
  | { readonly type: "link"; readonly value: RichTextLinkInfo | null }
  | { readonly type: "embed"; readonly value: RichTextEmbedInfo | null }
  | { readonly type: "rect"; readonly value: Rect | null }
  | { readonly type: "bytes-task"; readonly value: Promise<Uint8Array> };
