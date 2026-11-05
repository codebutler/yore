import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { EditingSelection } from "./editing-session-contract.ts";
import type { EditorBidiRequest } from "./editor-bidi-contract.ts";
import type { EditorIndentation } from "./editor-indentation-contract.ts";
import type { EditorSyntaxSnapshot } from "./editor-syntax.ts";
import type { EditorSearchMatch, EditorSearchQuery } from "./editor-search.ts";

export interface EditorBidiInput {
  readonly id: number;
  readonly request: EditorBidiRequest;
}
export interface EditorSyntaxInput {
  readonly id: number;
  readonly document: string;
  readonly language: CodeEditorLanguage;
}
export interface EditorIndentationInput extends EditorSyntaxInput {
  readonly selections: readonly EditingSelection[];
}
export interface EditorSyntaxReply {
  readonly id: number;
  readonly result?: EditorSyntaxSnapshot;
  readonly error?: unknown;
}
export interface EditorIndentationReply {
  readonly id: number;
  readonly result?: EditorIndentation;
  readonly error?: unknown;
}
export interface EditorSearchInput {
  readonly document: string;
  readonly query: EditorSearchQuery;
}
export interface EditorSearchResult {
  readonly matches: readonly EditorSearchMatch[];
  readonly error: string | null;
}
