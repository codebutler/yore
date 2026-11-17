/** Textarea offsets normalize CRLF and bare CR to LF. Preserve the original
 * bytes outside the browser's changed span when reconciling uncancelable input. */
export function textareaProjection(document: string): { text: string; offsets: number[] } {
  let text = "";
  const offsets = [0];
  for (let i = 0; i < document.length; i++) {
    const char = document[i];
    if (char === undefined) throw new Error("Textarea source character is missing");
    if (char === "\r" && document[i + 1] === "\n") i++;
    text += char === "\r" ? "\n" : char;
    offsets.push(i + 1);
  }
  return { text, offsets };
}

function requiredAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

export function textareaEdit(document: string, value: string, anchor: number, focus: number) {
  const old = textareaProjection(document);
  if (old.text === value) return null;
  let from = 0;
  while (
    from < old.text.length &&
    from < value.length &&
    requiredAt(old.text, from, "Original textarea") === requiredAt(value, from, "Edited textarea")
  )
    from++;
  // Never split a surrogate pair, even when the two emoji share a high surrogate.
  if (from && /[\uD800-\uDBFF]/.test(requiredAt(old.text, from - 1, "Original textarea"))) from--;
  let end = old.text.length;
  let nextEnd = value.length;
  while (
    end > from &&
    nextEnd > from &&
    requiredAt(old.text, end - 1, "Original textarea") ===
      requiredAt(value, nextEnd - 1, "Edited textarea")
  ) {
    end--;
    nextEnd--;
  }
  if (
    end < old.text.length &&
    /[\uDC00-\uDFFF]/.test(requiredAt(old.text, end, "Original textarea"))
  ) {
    end++;
    nextEnd++;
  }
  const edit = {
    from: requiredAt(old.offsets, from, "Textarea source offset"),
    to: requiredAt(old.offsets, end, "Textarea source offset"),
    text: value.slice(from, nextEnd),
  };
  const result = document.slice(0, edit.from) + edit.text + document.slice(edit.to);
  const offsets = textareaProjection(result).offsets;
  return {
    edit,
    selection: {
      anchor: requiredAt(offsets, anchor, "Textarea selection anchor"),
      focus: requiredAt(offsets, focus, "Textarea selection focus"),
    },
  };
}

export interface TextareaWindow {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export const TEXTAREA_SELECTION_LIMIT = 16_384;

/** Keep Chromium's editable textarea small even when the shared document is huge. */
export function textareaWindow(
  document: string,
  focus: number,
  previous?: TextareaWindow | null,
  anchor = focus,
): TextareaWindow {
  if (document.length <= 16_384) return { from: 0, to: document.length, text: document };
  const selectionFits = Math.abs(anchor - focus) <= TEXTAREA_SELECTION_LIMIT;
  if (
    previous &&
    focus >= previous.from + 512 &&
    focus <= previous.to - 512 &&
    (!selectionFits || (anchor >= previous.from && anchor <= previous.to))
  )
    return previous;
  let from = Math.max(0, focus - 2_048);
  let to = Math.min(document.length, Math.max(focus + 2_048, from + 4_096));
  if (selectionFits) {
    from = Math.min(from, anchor);
    to = Math.max(to, anchor);
  }
  // Never cut a CRLF or surrogate pair in half: browser textarea offsets
  // normalize CRLF and editing offsets must still refer to source bytes.
  if (
    from &&
    ((document[from] === "\n" && document[from - 1] === "\r") ||
      /[\uDC00-\uDFFF]/.test(requiredAt(document, from, "Textarea window")))
  )
    from--;
  if (
    to < document.length &&
    ((document[to] === "\n" && document[to - 1] === "\r") ||
      /[\uDC00-\uDFFF]/.test(requiredAt(document, to, "Textarea window")))
  )
    to++;
  return { from, to, text: document.slice(from, to) };
}

/** A clipped native selection must never be reconciled as a partial edit. */
export function textareaWindowContainsSelection(
  window: TextareaWindow,
  anchor: number,
  focus: number,
): boolean {
  return anchor >= window.from && anchor <= window.to && focus >= window.from && focus <= window.to;
}

export function textareaWindowEdit(
  window: TextareaWindow,
  value: string,
  anchor: number,
  focus: number,
) {
  const change = textareaEdit(window.text, value, anchor, focus);
  if (!change) return null;
  return {
    edit: {
      ...change.edit,
      from: window.from + change.edit.from,
      to: window.from + change.edit.to,
    },
    selection: {
      anchor: window.from + change.selection.anchor,
      focus: window.from + change.selection.focus,
    },
  };
}
