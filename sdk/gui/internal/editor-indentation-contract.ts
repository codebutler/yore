import type { EditingSelection } from "./editing-session-contract.ts";

export interface EditorIndentation {
  readonly edits: readonly { from: number; to: number; text: string }[];
  readonly selections: readonly EditingSelection[];
}
