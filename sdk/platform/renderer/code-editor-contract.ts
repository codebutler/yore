// Renderer-neutral contract for the retained source-code editor capability.
// Documents, languages, selections, and editing operations cross this seam;
// CodeMirror views, extensions, DOM nodes, CSS, and browser events do not.

export type CodeEditorLanguage = "markdown" | "html" | "wren" | null;
export type CodeEditorCollaborationId = string & {
  readonly __codeEditorCollaborationId: unique symbol;
};

export interface CodeEditorSelection {
  readonly line: number;
  readonly col: number;
}

export interface CodeEditorState {
  readonly document: string;
  readonly language: CodeEditorLanguage;
  readonly readOnly: boolean;
  /** Show the line-number gutter. Off by default: prose editors (Text, Weave's
   * Markdown pages) read better without it; code editors opt in. */
  readonly lineNumbers: boolean;
  readonly collaboration: CodeEditorCollaborationId | null;
}

export type CodeEditorAction =
  | { readonly type: "read-document" }
  | { readonly type: "read-selection" }
  | { readonly type: "set-document"; readonly document: string }
  | { readonly type: "insert-at-cursor"; readonly text: string }
  | {
      readonly type: "insert-at-end";
      readonly text: string;
      readonly cursorOffset: number | null;
    }
  | { readonly type: "append-line"; readonly text: string }
  | { readonly type: "replace-all"; readonly text: string }
  | { readonly type: "can-undo" }
  | { readonly type: "can-redo" }
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "focus" }
  | { readonly type: "open-search" }
  | { readonly type: "find-next" }
  | { readonly type: "find-previous" };

export type CodeEditorResult =
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: "selection"; readonly value: CodeEditorSelection };
