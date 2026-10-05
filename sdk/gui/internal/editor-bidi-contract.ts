import type { EditingSelection } from "./editing-session-contract.ts";

/** Unique logical lines plus line-relative carets. The session owns document
 * offsets, line separators, revision admission and application of the result. */
export interface EditorBidiRequest {
  readonly lines: readonly { readonly text: string; readonly direction?: "ltr" | "rtl" }[];
  readonly carets: readonly {
    readonly line: number;
    readonly selection: EditingSelection;
    readonly edge?: "left" | "right";
    readonly runEdge?: { readonly end: boolean; readonly association: -1 | 1 };
  }[];
  readonly right: boolean;
}
export type EditorBidiResult = readonly (EditingSelection | null)[];
export type EditorBidiReply =
  | { readonly id: number; readonly ok: true; readonly result: EditorBidiResult }
  | { readonly id: number; readonly ok: false; readonly error: unknown };
