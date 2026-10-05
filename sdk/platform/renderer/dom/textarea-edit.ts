/** Textarea offsets normalize CRLF and bare CR to LF. Preserve the original
 * bytes outside the browser's changed span when reconciling uncancelable input. */
export function textareaProjection(document: string): { text: string; offsets: number[] } {
  let text = "";
  const offsets = [0];
  for (let i = 0; i < document.length; i++) {
    const char = document[i];
    if (char === "\r" && document[i + 1] === "\n") i++;
    text += char === "\r" ? "\n" : char;
    offsets.push(i + 1);
  }
  return { text, offsets };
}

export function textareaEdit(document: string, value: string, anchor: number, focus: number) {
  const old = textareaProjection(document);
  if (old.text === value) return null;
  let from = 0;
  while (from < old.text.length && from < value.length && old.text[from] === value[from]) from++;
  // Never split a surrogate pair, even when the two emoji share a high surrogate.
  if (from && /[\uD800-\uDBFF]/.test(old.text[from - 1])) from--;
  let end = old.text.length;
  let nextEnd = value.length;
  while (end > from && nextEnd > from && old.text[end - 1] === value[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  if (end < old.text.length && /[\uDC00-\uDFFF]/.test(old.text[end])) {
    end++;
    nextEnd++;
  }
  const edit = { from: old.offsets[from], to: old.offsets[end], text: value.slice(from, nextEnd) };
  const result = document.slice(0, edit.from) + edit.text + document.slice(edit.to);
  const offsets = textareaProjection(result).offsets;
  return { edit, selection: { anchor: offsets[anchor], focus: offsets[focus] } };
}
