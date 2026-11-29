// What a TextBox does with a key it was HELD for (M1.7): a KeyDown handler
// ran first, did not call preventDefault(), and the key's default is now
// applied here — typing a character, Backspace, Delete, a new line. Pure,
// bun-tested; TextControl applies the result to its field.

export interface TextKey {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
}

/** Chords a text field does natively and nothing can re-apply: the
 *  clipboard, undo/redo, select all, and word-wise deletion. */
const EDITING_CHORDS = new Set(["a", "c", "v", "x", "z", "y", "Backspace", "Delete"]);

/** Whether a TextBox can re-apply a key's default ("replay"), must leave it
 *  to the browser ("native": the caret keys and editing chords), or has none
 *  (Enter in a one-line box — that is the Default button's; Escape). */
export function textKeyDefault(key: TextKey, multiline: boolean): "replay" | "native" | "none" {
  if (key.ctrl || key.meta)
    return EDITING_CHORDS.has(key.key.length === 1 ? key.key.toLowerCase() : key.key)
      ? "native"
      : "none";
  if (key.alt) return "none";
  if (key.key === "Enter") return multiline ? "replay" : "none";
  if (key.key === "Backspace" || key.key === "Delete") return "replay";
  return Array.from(key.key).length === 1 ? "replay" : "none";
}

/** The field after a key: the text with the selection replaced (or a
 *  character removed), and where the caret lands. null: nothing changes.
 *  A missing selection is a caret at the end. */
export function applyTextKey(
  key: string,
  value: string,
  selection: { readonly from: number; readonly to: number } | null,
): { value: string; caret: number } | null {
  const from = Math.max(0, Math.min(selection?.from ?? value.length, value.length));
  const to = Math.max(from, Math.min(selection?.to ?? value.length, value.length));
  const put = (text: string, start: number, end: number) => ({
    value: value.slice(0, start) + text + value.slice(end),
    caret: start + text.length,
  });
  if (key === "Enter") return put("\n", from, to);
  if (key === "Backspace") {
    if (from !== to) return put("", from, to);
    if (from === 0) return null;
    return put("", from - codeUnitsBefore(value, from), from);
  }
  if (key === "Delete") {
    if (from !== to) return put("", from, to);
    if (from === value.length) return null;
    return put("", from, from + codeUnitsAfter(value, from));
  }
  if (Array.from(key).length !== 1) return null;
  return put(key, from, to);
}

/** 2 when the character before `at` is a surrogate pair, else 1. */
function codeUnitsBefore(value: string, at: number): number {
  const low = value.charCodeAt(at - 1);
  const high = value.charCodeAt(at - 2);
  return at >= 2 && low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? 2 : 1;
}

function codeUnitsAfter(value: string, at: number): number {
  const high = value.charCodeAt(at);
  return high >= 0xd800 && high <= 0xdbff && at + 1 < value.length ? 2 : 1;
}
