import type {
  RichTextRange as TextRange,
  RichTextSelection as TextSelection,
} from "./rich-text-contract.ts";

/** Where a pointer context menu acts. A press inside a non-empty selection
 * keeps it; anywhere else the caret moves to the pressed offset first, so the
 * menu acts on what was clicked. The returned selection is what the menu must
 * read: a shared editing owner applies the move asynchronously, so reading the
 * owner's selection right after requesting it still reports the old range. */
export function richContextMenuTarget(
  current: TextSelection | null,
  at: number | null,
): { readonly move: TextRange | null; readonly selection: TextSelection | null } {
  if (at == null) return { move: null, selection: current };
  const inside =
    current != null &&
    current.from !== current.to &&
    at >= Math.min(current.from, current.to) &&
    at <= Math.max(current.from, current.to);
  if (inside) return { move: null, selection: current };
  return { move: { from: at, to: at }, selection: { from: at, to: at, direction: "none" } };
}
